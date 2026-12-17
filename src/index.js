// Paintball Arena — servidor Cloudflare
//  • /ws?topic=pb:ABCD  -> sala em tempo real (Durable Object, WebSocket)
//  • /api/leaderboard   -> ranking (D1)
//  • a sala também roda a partida (servidor decide tiros, dano, modos) e grava o ranking no D1
//  • qualquer outra rota -> serve o jogo (pasta /public)
import { DurableObject } from "cloudflare:workers";
import { Match, AI_DIFF } from "./match.js";
const BOT_NAMES = ["Rex", "Luna", "Blaze", "Nina", "Dash", "Tico", "Zara", "Bolt"], AI_KEYS = ["", "facil", "normal", "dificil"];

const N_THEMES = 4, N_COLORS = 7; // têm que bater com THEMES e OBS_COLS do jogo
const RELAY_OK = new Set(["vs"]);   // únicos eventos que o servidor apenas repassa (sinalização de voz)

const TOPIC = /^pb:([A-Z0-9]{4}|lobby)$/;
const NICK = /^[\p{L}\p{N} _-]{1,12}$/u;
const PRICES = { barrett: 6000, awm: 3500, svd: 1500, smt: 2500, mp5: 1500, uzi: 800, ar16: 3500, ak47: 2200, m16: 1200, aa12: 4000, rem800: 1000, m4s: 2200 };
const CLS = { svd: 0, awm: 0, barrett: 0, uzi: 1, mp5: 1, smt: 1, m16: 2, ak47: 2, ar16: 2, rem800: 3, m4s: 3, aa12: 3 };
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "content-type, authorization" };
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
    this.match = null; this.tickId = null;
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected websocket", { status: 426 });
    const lobby = request.headers.get("x-topic") === "pb:lobby"; this.topic = (request.headers.get("x-topic") || "").slice(3);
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
      if (typeof m.key === "string" && m.key.length > 0 && m.key.length <= 16) { att.key = m.key; ws.serializeAttachment(att); this.sendPresence(ws); if (this.match) this.match.back(att.key); }
    } else if (m.t === "track") {
      if (!att.key || !m.meta || typeof m.meta !== "object") return;
      if (JSON.stringify(m.meta).length > 1200) return;
      att.meta = m.meta; ws.serializeAttachment(att); this.sendPresence();
    } else if (m.t === "untrack") {
      if (!att.key) return;
      att.meta = null; ws.serializeAttachment(att); this.sendPresence();
    } else if (m.t === "bc") {
      if (!att.key || typeof m.event !== "string" || m.event.length > 16) return;
      const pl = m.payload, k = att.key, mt = this.match;
      if (RELAY_OK.has(m.event)) { if (JSON.stringify(pl || null).length > 6000) return; this.emit(m.event, pl, null, ws); return; }
      if (m.event === "start") { this.tryStart(att, pl); return; }
      if (!mt || !pl || typeof pl !== "object") return;
      if (m.event === "p") mt.onPos(k, pl.a);
      else if (m.event === "f") mt.onFire(k, pl);
      else if (m.event === "rl") mt.onReload(k, pl.g);
      else if (m.event === "wp") mt.onWeapon(k, pl.w);
      else if (m.event === "g") mt.onGrenade(k, pl);
      else if (m.event === "mk") mt.onMed(k);
    }
  }

  /* envia um evento a todos (ou só a `only`, ou a todos menos `except`) */
  emit(event, payload, only, except) {
    const out = JSON.stringify({ t: "bc", event, payload });
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue; const a = ws.deserializeAttachment();
      if (only && !(a && a.key === only)) continue;
      if (typeof except === "string" && a && a.key === except) continue;
      try { ws.send(out); } catch (e) { /* conexão fechando */ }
    }
  }

  isHost(key) {
    const all = [];
    for (const ws of this.ctx.getWebSockets()) { const a = ws.deserializeAttachment(); if (a && a.key && a.meta) all.push({ id: a.key, j: Number(a.meta.j) || 0 }); }
    all.sort((x, y) => x.j - y.j || (x.id < y.id ? -1 : 1));
    return all.length > 0 && all[0].id === key;
  }

  tryStart(att, pl) {
    if ((this.match && !this.match.over) || !att.key || !pl || !this.isHost(att.key)) return;
    const size = Math.max(1, Math.min(4, pl.m | 0)), rounds = [1, 3, 5, 7, 9].includes(pl.r | 0) ? pl.r | 0 : 3, gm = Math.max(0, Math.min(3, pl.g | 0));
    const roster = [], seen = new Set();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment(); if (!a || !a.key || !a.meta || seen.has(a.key)) continue;
      const t = a.meta.t; if (t !== 0 && t !== 1) continue; const n = String(a.meta.n || "").trim();
      seen.add(a.key); roster.push({ id: a.key, n: NICK.test(n) ? n : "Jogador", t, j: Number(a.meta.j) || 0, e: Array.isArray(a.meta.e) ? a.meta.e.slice(0, 4).map((v) => (typeof v === "string" && v.length <= 12 ? v : null)) : [] });
    }
    const c = [roster.filter((r) => r.t === 0).length, roster.filter((r) => r.t === 1).length];
    const aiKey = gm !== 3 ? AI_KEYS[pl.ai | 0] || "" : "";
    if (aiKey) { // IAs completam cada time até o tamanho escolhido
      if (c[0] + c[1] < 1 || c[0] > size || c[1] > size) return;
      if (gm !== 0 && size < 2) { this.emit("err", { m: "Esse modo precisa de pelo menos 2 jogadores em cada time (2v2 ou mais)." }, att.key); return; }
      const names = BOT_NAMES.slice().sort(() => Math.random() - .5); let ni = 0;
      for (const t of [0, 1]) for (let i = c[t]; i < size; i++) roster.push({ id: "bot" + t + i, n: "[IA] " + names[ni++ % names.length], t, j: 1e15 + ni, bot: true, e: [] });
    } else {
    if (c[0] < 1 || c[1] < 1 || c[0] > size || c[1] > size) return;
    if (gm !== 0 && (size < 2 || c[0] < 2 || c[1] < 2)) { this.emit("err", { m: "Esse modo precisa de pelo menos 2 jogadores em cada time (2v2 ou mais)." }, att.key); return; }
    }
    const seed = (Math.random() * 1e9) | 0;
    this.match = new Match({ seed, size, rounds, gm, roster, ai: aiKey }, {
      emit: (ev, p, only, except) => this.emit(ev, p, only, except),
      save: (r) => this.ctx.waitUntil(saveMatch(this.env, r, this.topic).catch(() => {})),
      done: () => this.stopTick(),
    }, N_THEMES, N_COLORS);
    this.match.start(); this.stopTick(); this.tickId = setInterval(() => { try { if (this.match) this.match.tick(); } catch (e) { console.error("tick", e); } }, 50);
  }
  stopTick() { if (this.tickId) { clearInterval(this.tickId); this.tickId = null; } this.matchEndedAt = Date.now(); }

  async webSocketClose(ws, code) {
    try { ws.close(code && code !== 1005 && code !== 1006 ? code : 1000); } catch (e) { /* já fechado */ }
    const a = ws.deserializeAttachment(); if (this.match && a && a.key) this.match.drop(a.key);
    this.sendPresence(null, ws);
  }

  async webSocketError(ws) { const a = ws.deserializeAttachment(); if (this.match && a && a.key) this.match.drop(a.key); this.sendPresence(null, ws); }
}

/* ------------------------------------------------------------------ *
 *  Banco D1: ranking e histórico (as tabelas são criadas sozinhas)
 * ------------------------------------------------------------------ */
let schemaReady = null;
function ensureSchema(db) {
  if (!schemaReady) {
    schemaReady = (async () => {
      await db.batch([
        db.prepare("CREATE TABLE IF NOT EXISTS players (nick TEXT PRIMARY KEY COLLATE NOCASE, games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL)"),
        db.prepare("CREATE TABLE IF NOT EXISTS matches (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT, mode INTEGER NOT NULL, rounds INTEGER NOT NULL, score0 INTEGER NOT NULL, score1 INTEGER NOT NULL, winner INTEGER NOT NULL, ended_at INTEGER NOT NULL)"),
        db.prepare("CREATE TABLE IF NOT EXISTS match_players (match_id INTEGER NOT NULL, nick TEXT NOT NULL, team INTEGER NOT NULL, won INTEGER NOT NULL)"),
        db.prepare("CREATE INDEX IF NOT EXISTS idx_players_wins ON players(wins DESC)"),
      ]);
      // colunas novas (bancos antigos recebem aqui; se já existirem, o erro é ignorado)
      for (const q of [
        "ALTER TABLE players ADD COLUMN kills INTEGER NOT NULL DEFAULT 0", "ALTER TABLE players ADD COLUMN deaths INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE players ADD COLUMN headshots INTEGER NOT NULL DEFAULT 0", "ALTER TABLE players ADD COLUMN caps INTEGER NOT NULL DEFAULT 0",
        "ALTER TABLE matches ADD COLUMN gm INTEGER NOT NULL DEFAULT 0", "ALTER TABLE match_players ADD COLUMN kills INTEGER NOT NULL DEFAULT 0", "ALTER TABLE match_players ADD COLUMN deaths INTEGER NOT NULL DEFAULT 0",
      ]) { try { await db.prepare(q).run(); } catch (e) { /* coluna já existe */ } }
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

async function leaderboard(env) {
  await ensureSchema(env.DB);
  const { results } = await env.DB.prepare("SELECT nick, games, wins, losses, kills, deaths, headshots, caps FROM players ORDER BY wins DESC, kills DESC, games ASC, nick ASC LIMIT 20").all();
  return json({ players: results }, 200, { "Cache-Control": "public, max-age=15" });
}

// Chamado pela sala quando a partida acaba. Só o servidor grava (o jogo não consegue mais mandar resultado).
async function saveMatch(env, r, code) {
  await ensureSchema(env.DB);
  const now = Date.now(), w = r.winner === 0 || r.winner === 1 ? r.winner : -1, sc = r.score;
  const res = await env.DB.prepare("INSERT INTO matches (code, mode, rounds, score0, score1, winner, ended_at, gm) VALUES (?,?,?,?,?,?,?,?)").bind(/^[A-Z0-9]{4}$/.test(code || "") ? code : null, r.size, r.rounds, sc[0], sc[1], w, now, r.gm).run();
  const id = res.meta.last_row_id, stmts = [];
  for (const p of r.players) {
    const won = w >= 0 && p.t === w ? 1 : 0, lost = w >= 0 && p.t !== w ? 1 : 0;
    stmts.push(env.DB.prepare("INSERT INTO match_players (match_id, nick, team, won, kills, deaths) VALUES (?,?,?,?,?,?)").bind(id, p.n, p.t, won, p.k, p.d));
    stmts.push(env.DB.prepare("INSERT INTO players (nick, games, wins, losses, last_seen, kills, deaths, headshots, caps) VALUES (?,1,?,?,?,?,?,?,?) ON CONFLICT(nick) DO UPDATE SET games = games + 1, wins = wins + ?, losses = losses + ?, last_seen = ?, kills = kills + ?, deaths = deaths + ?, headshots = headshots + ?, caps = caps + ?").bind(p.n, won, lost, now, p.k, p.d, p.hs, p.c, won, lost, now, p.k, p.d, p.hs, p.c));
  }
  await env.DB.batch(stmts);
}


/* ------------------------------------------------------------------ *
 *  Contas: apelido + senha (obrigatória). A senha nunca é guardada: só um hash PBKDF2 com sal.
 *  Guarda dinheiro e armas da loja. O servidor confere o que o jogo manda salvar.
 * ------------------------------------------------------------------ */
let acctReady = null;
function ensureAccounts(db) {
  if (!acctReady) {
    acctReady = db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS accounts (nick TEXT PRIMARY KEY COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, saved_at INTEGER NOT NULL, fails INTEGER NOT NULL DEFAULT 0, lock_until INTEGER NOT NULL DEFAULT 0)"),
      db.prepare("CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, nick TEXT NOT NULL COLLATE NOCASE, exp INTEGER NOT NULL)"),
    ]).catch((e) => { acctReady = null; throw e; });
  }
  return acctReady;
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const unhex = (h) => new Uint8Array(h.match(/../g).map((x) => parseInt(x, 16)));
async function hashPass(pass, saltHex) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unhex(saltHex), iterations: 100000 }, key, 256));
}
const same = (a, b) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const DEFAULT_DATA = { money: 1000, owned: [], equip: [null, null, null, null] };
function cleanData(d, prev, elapsedSec) {
  const out = { money: 0, owned: [], equip: [null, null, null, null] };
  if (!d || typeof d !== "object") return { ...(prev || DEFAULT_DATA) };
  const owned = Array.isArray(d.owned) ? [...new Set(d.owned.filter((id) => typeof id === "string" && PRICES[id]))] : [];
  const pv = prev || DEFAULT_DATA; let money = Math.max(0, Math.min(9999999, Math.floor(Number(d.money)) || 0));
  const bought = owned.filter((id) => !pv.owned.includes(id)).reduce((a, id) => a + PRICES[id], 0);
  const maxGain = 2500 + Math.max(0, elapsedSec) * 15; // teto de ganho desde o último salvamento (uma partida rende bem menos)
  if (money + bought > pv.money + maxGain) return { ...pv, rejected: true };
  out.money = money; out.owned = pv.owned.filter((id) => owned.includes(id)).concat(owned.filter((id) => !pv.owned.includes(id)));
  out.equip = [0, 1, 2, 3].map((c) => { const id = d.equip && d.equip[c]; return typeof id === "string" && out.owned.includes(id) && CLS[id] === c ? id : null; });
  return out;
}
const PASS_MIN = 6;
async function readBody(request) { try { const t = await request.text(); if (t.length > 4000) return null; const b = JSON.parse(t); return b && typeof b === "object" ? b : null; } catch (e) { return null; } }
async function newSession(env, nick) {
  const b = new Uint8Array(24); crypto.getRandomValues(b); const token = hex(b), exp = Date.now() + 60 * 864e5;
  await env.DB.prepare("INSERT INTO sessions (token, nick, exp) VALUES (?,?,?)").bind(token, nick, exp).run();
  await env.DB.prepare("DELETE FROM sessions WHERE exp < ?").bind(Date.now()).run();
  return token;
}
async function authed(env, request) {
  const h = request.headers.get("authorization") || "", m = /^Bearer ([0-9a-f]{48})$/.exec(h); if (!m) return null;
  const r = await env.DB.prepare("SELECT s.nick AS nick, a.data AS data, a.saved_at AS saved_at FROM sessions s JOIN accounts a ON a.nick = s.nick WHERE s.token = ? AND s.exp > ?").bind(m[1], Date.now()).first();
  return r ? { nick: r.nick, data: JSON.parse(r.data), saved_at: r.saved_at, token: m[1] } : null;
}
async function accountApi(env, request, path) {
  await ensureAccounts(env.DB); const now = Date.now();
  if (path === "/api/register" && request.method === "POST") {
    const b = await readBody(request); if (!b) return json({ error: "Pedido inválido." }, 400);
    const nick = String(b.nick || "").trim(), pass = typeof b.pass === "string" ? b.pass : "";
    if (!NICK.test(nick)) return json({ error: "Apelido: 1 a 12 letras, números, espaço, _ ou -." }, 400);
    if (pass.length < PASS_MIN || pass.length > 64) return json({ error: `A senha é obrigatória (mínimo ${PASS_MIN} caracteres).` }, 400);
    if (await env.DB.prepare("SELECT 1 FROM accounts WHERE nick = ?").bind(nick).first()) return json({ error: "Esse apelido já tem conta." }, 409);
    const sb = new Uint8Array(16); crypto.getRandomValues(sb); const salt = hex(sb), hash = await hashPass(pass, salt);
    const start = b.data ? cleanData(b.data, { money: 1000, owned: [], equip: [null, null, null, null] }, 3200) : DEFAULT_DATA; // leva o progresso de visitante (até ~50 mil) if (start.rejected) Object.assign(start, DEFAULT_DATA);
    delete start.rejected;
    try { await env.DB.prepare("INSERT INTO accounts (nick, salt, hash, data, created, saved_at) VALUES (?,?,?,?,?,?)").bind(nick, salt, hash, JSON.stringify(start), now, now).run(); } catch (e) { return json({ error: "Esse apelido já tem conta." }, 409); }
    return json({ token: await newSession(env, nick), nick, data: start });
  }
  if (path === "/api/login" && request.method === "POST") {
    const b = await readBody(request); if (!b) return json({ error: "Pedido inválido." }, 400);
    const nick = String(b.nick || "").trim(), pass = typeof b.pass === "string" ? b.pass : "";
    const a = NICK.test(nick) && pass.length >= 1 && pass.length <= 64 ? await env.DB.prepare("SELECT nick, salt, hash, data, fails, lock_until FROM accounts WHERE nick = ?").bind(nick).first() : null;
    if (a && a.lock_until > now) return json({ error: "Muitas tentativas erradas. Tente de novo em alguns minutos." }, 429);
    const ok = a && same(await hashPass(pass, a.salt), a.hash);
    if (!ok) { if (a) { const f = a.fails + 1; await env.DB.prepare("UPDATE accounts SET fails = ?, lock_until = ? WHERE nick = ?").bind(f >= 6 ? 0 : f, f >= 6 ? now + 5 * 60000 : 0, a.nick).run(); } return json({ error: "Apelido ou senha incorretos." }, 401); }
    if (a.fails) await env.DB.prepare("UPDATE accounts SET fails = 0, lock_until = 0 WHERE nick = ?").bind(a.nick).run();
    return json({ token: await newSession(env, a.nick), nick: a.nick, data: JSON.parse(a.data) });
  }
  const me = await authed(env, request); if (!me) return json({ error: "Sessão expirada. Entre de novo." }, 401);
  if (path === "/api/me" && request.method === "GET") return json({ nick: me.nick, data: me.data });
  if (path === "/api/save" && request.method === "POST") {
    const b = await readBody(request); if (!b) return json({ error: "Pedido inválido." }, 400);
    const d = cleanData(b.data, me.data, (now - me.saved_at) / 1000), rej = !!d.rejected; delete d.rejected;
    if (!rej) await env.DB.prepare("UPDATE accounts SET data = ?, saved_at = ? WHERE nick = ?").bind(JSON.stringify(d), now, me.nick).run();
    return json({ data: d, rejected: rej });
  }
  if (path === "/api/logout" && request.method === "POST") { await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(me.token).run(); return json({ ok: true }); }
  return json({ error: "não encontrado" }, 404);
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
    } catch (e) {
      return json({ error: "erro no banco de dados" }, 500);
    }
    if (/^\/api\/(register|login|me|save|logout)$/.test(url.pathname)) { try { return await accountApi(env, request, url.pathname); } catch (e) { console.error(e); return json({ error: "erro no banco de dados" }, 500); } }
    if (url.pathname.startsWith("/api/")) return json({ error: "não encontrado" }, 404);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Paintball Arena", { status: 200 });
  },
};
