// Paintball Arena — servidor Cloudflare
//  • /ws?topic=pb:ABCD  -> sala em tempo real (Durable Object, WebSocket)
//  • /api/leaderboard   -> ranking (D1)
//  • /api/match (POST)  -> registra o resultado de uma partida (D1)
//  • qualquer outra rota -> serve o jogo (pasta /public)
import { DurableObject } from "cloudflare:workers";

const TOPIC = /^pb:([A-Z0-9]{4}|lobby)$/;
const NICK = /^[\p{L}\p{N} _-]{1,12}$/u;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "content-type" };
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", ...CORS, ...extra } });

/* ------------------------------------------------------------------ *
 *  Sala em tempo real: uma instância por código de sala (e uma "lobby")
 *  Faz o mesmo papel do Supabase Realtime: presença + mensagens.
 * ------------------------------------------------------------------ */
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.rate = new WeakMap();
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
    const lobby = request.headers.get("x-topic") === "pb:lobby";
    if (this.ctx.getWebSockets().length >= (lobby ? 300 : 16)) return new Response("Sala cheia", { status: 503 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ key: null, meta: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  presence(exclude) {
    const state = {};
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const a = ws.deserializeAttachment();
      if (a && a.key && a.meta) state[a.key] = a.meta;
    }
    return state;
  }

  sendPresence(only, exclude) {
    const msg = JSON.stringify({ t: "presence", state: this.presence(exclude) });
    for (const ws of only ? [only] : this.ctx.getWebSockets()) {
      if (ws === exclude) continue; try { ws.send(msg); } catch (e) { /* conexão fechando */ } }
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string" || raw.length > 16384) return;
    // limite de mensagens por segundo (anti-flood)
    const now = Date.now();
    let r = this.rate.get(ws);
    if (!r || now - r.t > 1000) { r = { t: now, n: 0 }; this.rate.set(ws, r); }
    if (++r.n > 150) return;

    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== "object") return;
    const att = ws.deserializeAttachment() || { key: null, meta: null };

    if (m.t === "join") {
      if (typeof m.key === "string" && m.key.length > 0 && m.key.length <= 16) { att.key = m.key; ws.serializeAttachment(att); this.sendPresence(ws); }
    } else if (m.t === "track") {
      if (!att.key || !m.meta || typeof m.meta !== "object") return;
      if (JSON.stringify(m.meta).length > 1200) return;
      att.meta = m.meta; ws.serializeAttachment(att); this.sendPresence();
    } else if (m.t === "untrack") {
      if (!att.key) return;
      att.meta = null; ws.serializeAttachment(att); this.sendPresence();
    } else if (m.t === "bc") {
      if (!att.key || typeof m.event !== "string" || m.event.length > 16) return;
      const out = JSON.stringify({ t: "bc", event: m.event, payload: m.payload });
      for (const other of this.ctx.getWebSockets()) { if (other !== ws) { try { other.send(out); } catch (e) { /* ignorar */ } } }
    }
  }

  async webSocketClose(ws, code) {
    try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000); } catch (e) { /* já fechado */ }
    this.sendPresence(null, ws);
  }

  async webSocketError(ws) { this.sendPresence(null, ws); }
}

/* ------------------------------------------------------------------ *
 *  Banco D1: ranking e histórico (as tabelas são criadas sozinhas)
 * ------------------------------------------------------------------ */
let schemaReady = null;
function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS players (nick TEXT PRIMARY KEY COLLATE NOCASE, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL)"),
      db.prepare("CREATE TABLE IF NOT EXISTS matches (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, mode INTEGER NOT NULL, rounds INTEGER NOT NULL, score0 INTEGER NOT NULL, score1 INTEGER NOT NULL, winner INTEGER NOT NULL, ended_at INTEGER NOT NULL)"),
      db.prepare("CREATE TABLE IF NOT EXISTS match_players (match_id INTEGER NOT NULL, nick TEXT NOT NULL, team INTEGER NOT NULL, won INTEGER NOT NULL)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_players_wins ON players(wins DESC)"),
    ]).catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

async function leaderboard(env) {
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare("SELECT nick, games, wins, losses FROM players ORDER BY wins DESC, games ASC, nick ASC LIMIT 20").all();
  return json({ players: results }, 200, { "Cache-Control": "public, max-age=15" });
}

async function saveMatch(request, env) {
  let b;
  try { b = await request.json(); } catch (e) { return json({ error: "json inválido" }, 400); }
  const mode = b && b.mode | 0, rounds = b && b.rounds | 0, sc = b && b.score, pl = b && b.players;
  if (!(mode >= 1 && mode <= 4) || !(rounds >= 1 && rounds <= 9)) return json({ error: "modo/rodadas inválidos" }, 400);
  if (!Array.isArray(sc) || sc.length !== 2 || !sc.every((n) => Number.isInteger(n) && n >= 0 && n <= 9) || sc[0] === sc[1]) return json({ error: "placar inválido" }, 400);
  if (!Array.isArray(pl) || pl.length < 2 || pl.length > 8) return json({ error: "jogadores inválidos" }, 400);
  const per = [0, 0];
  for (const p of pl) {
    if (!p || typeof p.n !== "string" || !NICK.test(p.n) || (p.t !== 0 && p.t !== 1)) return json({ error: "jogador inválido" }, 400);
    per[p.t]++;
  }
  if (per[0] < 1 || per[1] < 1 || per[0] > mode || per[1] > mode) return json({ error: "times inválidos" }, 400);
  const code = typeof b.code === "string" && /^[A-Z0-9]{4}$/.test(b.code) ? b.code : null;
  const winner = sc[0] > sc[1] ? 0 : 1, now = Date.now();

  await ensureSchema(env.DB);
  if (code) { // evita registrar a mesma partida duas vezes
    const dup = await env.DB.prepare("SELECT id FROM matches WHERE code = ? AND ended_at > ?").bind(code, now - 120000).first();
    if (dup) return json({ ok: true, duplicate: true });
  }
  const res = await env.DB.prepare("INSERT INTO matches (code, mode, rounds, score0, score1, winner, ended_at) VALUES (?,?,?,?,?,?,?)").bind(code, mode, rounds, sc[0], sc[1], winner, now).run();
  const id = res.meta.last_row_id;
  const stmts = [];
  for (const p of pl) {
    const won = p.t === winner ? 1 : 0;
    stmts.push(env.DB.prepare("INSERT INTO match_players (match_id, nick, team, won) VALUES (?,?,?,?)").bind(id, p.n, p.t, won));
    stmts.push(env.DB.prepare("INSERT INTO players (nick, games, wins, losses, last_seen) VALUES (?,1,?,?,?) ON CONFLICT(nick) DO UPDATE SET games = games + 1, wins = wins + ?, losses = losses + ?, last_seen = ?").bind(p.n, won, 1 - won, now, won, 1 - won, now));
  }
  await env.DB.batch(stmts);
  return json({ ok: true, id });
}

/* ------------------------------------------------------------------ */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === "/ws") {
      const topic = url.searchParams.get("topic") || "";
      if (!TOPIC.test(topic)) return new Response("tópico inválido", { status: 400 });
      if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(topic));
      const req = new Request(request);
      req.headers.set("x-topic", topic);
      return stub.fetch(req);
    }
    try {
      if (url.pathname === "/api/leaderboard" && request.method === "GET") return await leaderboard(env);
      if (url.pathname === "/api/match" && request.method === "POST") return await saveMatch(request, env);
    } catch (e) {
      return json({ error: "erro no banco de dados" }, 500);
    }
    if (url.pathname.startsWith("/api/")) return json({ error: "não encontrado" }, 404);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Paintball Arena", { status: 200 });
  },
};
