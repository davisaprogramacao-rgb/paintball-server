// Motor da partida (roda dentro da sala / Durable Object). O SERVIDOR decide: posição válida, tiros,
// munição, dano, mortes, prisão, bandeiras, placar e ranking. O cliente só envia intenções.
import { ARENA, GRENADE, stepGrenade, WEAPONS, SHOP_STATS, weaponFor, BASE_Z, FLAG_POS, JAIL_POS, genCols, collideCols, rayCols, raySphere } from "./shared.js";

export const SHIELD = 100; // escudo extra (estilo Fortnite): absorve o dano antes da vida
export const COUNT_T = 3.5, ROUND_T = 120, END_T = 4, CAP_GOAL = 3;
export const GM = { CLASSIC: 0, KO: 1, INFECT: 2, FLAG: 3 };
const HIST_MS = 450;
// IAs do servidor (só nos modos Clássico, Nocaute e Infecção)
export const AI_DIFF = {
  facil:   { react: .8,  err: .08,  turn: 2.6, spd: 3.6, dmg: .7, rate: 1.6, sight: 40, head: .04 },
  normal:  { react: .42, err: .045, turn: 4.2, spd: 4.4, dmg: 1,  rate: 1.2, sight: 55, head: .1 },
  dificil: { react: .2,  err: .022, turn: 7,   spd: 5.2, dmg: 1,  rate: 1,   sight: 75, head: .22 },
};
const TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, k) => a + (b - a) * k, rnd = (a, b) => a + Math.random() * (b - a);
const angDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
const now = () => Date.now();
const r2 = (v) => Math.round(v * 100) / 100;
const fin = (v) => typeof v === "number" && Number.isFinite(v);

export class Match {
  /** cfg: {seed, size, rounds, gm, roster:[{id,n,t,j}]}; io: {emit(ev,payload,onlyId?), save(result), done()} */
  constructor(cfg, io, nThemes, nColors) {
    this.io = io; this.seed = cfg.seed; this.size = cfg.size; this.rounds = cfg.rounds; this.gm = cfg.gm;
    this.cols = genCols(cfg.seed, nThemes, nColors).cols; this.D = AI_DIFF[cfg.ai] || null; this.aiKey = AI_DIFF[cfg.ai] ? cfg.ai : ""; this.hasBots = false; this.lastTick = now();
    this.P = new Map();
    for (const r of cfg.roster) this.P.set(r.id, { eq: [0, 1, 2, 3].map((i) => { const v = Array.isArray(r.e) ? r.e[i] : null; return typeof v === 'string' && SHOP_STATS[v] && SHOP_STATS[v].cls === i ? v : null; }), bot: !!r.bot, id: r.id, n: r.n, t0: r.t, t: r.t, j: r.j, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, w: 2, vx: 0, vz: 0, ground: 1, hp: 100, alive: true, jailed: false, ammo: [], relEnd: 0, cd: 0, inv: 0, lastP: 0, grace: 0, lastFix: 0, hist: [], respAt: 0, k: 0, d: 0, hs: 0, cap: 0, out: false, outAt: 0, carry: -1 });
    for (const p of this.P.values()) if (p.bot) { this.hasBots = true; p.w = [2, 2, 2, 1, 1, 3, 0][Math.floor(Math.random() * 7)]; p.dmgMul = this.D ? this.D.dmg : 1; this.resetBot(p); }
    for (const t of [0, 1]) [...this.P.values()].filter((p) => p.bot && p.t0 === t).forEach((p, i) => { p.role = i % 3 === 1 ? "def" : "atk"; }); // Barra Bandeira: quem ataca e quem defende
    this.score = [0, 0]; this.round = 0; this.phase = "idle"; this.phaseEnd = 0; this.kills = [0, 0]; this.caps = [0, 0]; this.flag = [null, null]; // flag[t] = id de quem carrega a bandeira do time t (ou null)
    this.over = false; this.totalKills = [0, 0]; this.totalCaps = [0, 0]; this.gren = []; this.gid = 0;
  }

  /* ---------- ciclo ---------- */
  start() { const bots = [...this.P.values()].filter((p) => p.bot).map((p) => ({ id: p.id, n: p.n, t: p.t0, j: p.j, w: p.w })); this.io.emit("start", { seed: this.seed, m: this.size, r: this.rounds, g: this.gm, bots, ai: this.hasBots ? this.aiKey : "" }); this.startRound(1); }
  list(t) { return [...this.P.values()].filter((p) => p.t === t && !p.out); }
  spawn(p) {
    const lst = [...this.P.values()].filter((q) => q.t === p.t && (!q.out || q.id === p.id)).sort((a, b) => a.j - b.j || (a.id < b.id ? -1 : 1));
    const i = Math.max(0, lst.findIndex((q) => q.id === p.id)), n = Math.max(1, lst.length);
    return { x: Math.max(-12, Math.min(12, (i - (n - 1) / 2) * 3)), z: p.t === 0 ? -ARENA + 2.2 : ARENA - 2.2, yaw: p.t === 0 ? Math.PI : 0 };
  }
  place(p, s) { p.x = s.x; p.z = s.z; p.y = 0; p.yaw = s.yaw; p.hist.length = 0; p.grace = now() + 700; p.lastP = now(); }
  wp(p, w) { return weaponFor(w, p.eq[w]); }
  fullAmmo(p) { p.sh = SHIELD; p.gr = GRENADE.count; p.grCd = 0; p.grRelEnd = 0; p.kits = 1; p.healEnd = 0; p.ammo = WEAPONS.map((w, i) => this.wp(p, i).mag); p.relEnd = 0; p.cd = 0; }
  startRound(r) {
    this.round = r; this.gren = []; this.phase = "count"; this.phaseEnd = now() + COUNT_T * 1000; this.kills = [0, 0]; this.caps = [0, 0]; this.flag = [null, null];
    const sp = [];
    for (const p of this.P.values()) p.t = p.t0;
    for (const p of this.P.values()) { p.hp = 100; p.alive = !p.out; p.jailed = false; p.inv = 0; p.respAt = 0; if (p.bot) this.resetBot(p); this.fullAmmo(p); const s = this.spawn(p); this.place(p, s); sp.push([p.id, p.t, r2(s.x), r2(s.z), r2(s.yaw)]); }
    this.io.emit("rd", { r, g: this.gm, sp, s: this.score });
    if (this.gm === GM.FLAG) this.sendFlags();
  }
  sendFlags() { this.io.emit("fl", { c: this.flag, k: this.caps }); }

  tick() {
    if (this.over) return; const t = now(), dt = Math.min(.25, (t - this.lastTick) / 1000); this.lastTick = t;
    // reconexões demoradas = saiu da partida
    for (const p of this.P.values()) if (p.out && !p.gone && t - p.outAt > 12000) { p.gone = true; p.alive = false; }
    if (this.phase === "count") { if (t >= this.phaseEnd) { this.phase = "fight"; this.phaseEnd = t + ROUND_T * 1000; this.io.emit("fg", { t: ROUND_T }); } return; }
    if (this.phase === "end") { if (t >= this.phaseEnd) this.afterEnd(); return; }
    if (this.phase !== "fight") return;
    this.stepGren(t); if (this.hasBots) this.tickBots(t, dt);
    for (const p of this.P.values()) {
      if (p.healEnd && t >= p.healEnd) { p.healEnd = 0; if (p.kits > 0 && p.hp < 100) { p.kits--; p.hp = Math.min(100, p.hp + 60); this.io.emit("heal", { i: p.id, hp: p.hp, k: p.kits }); } }
      if (p.grRelEnd && t >= p.grRelEnd - 120) { p.gr = GRENADE.count; p.grRelEnd = 0; }
      if (p.relEnd && t >= p.relEnd - 120) { p.ammo[p.w] = this.wp(p, p.w).mag; p.relEnd = 0; }
      if (!p.alive && !p.out && p.respAt && t >= p.respAt) this.respawn(p);
    }
    if (this.gm === GM.FLAG) this.tickFlag();
    const forfeit = this.forfeit(); if (forfeit >= 0) return this.endMatch(forfeit);
    this.checkEnd(t >= this.phaseEnd);
  }
  forfeit() {
    if (this.hasBots) { const h = [...this.P.values()].filter((p) => !p.bot && !p.gone).length; return h === 0 ? (this.score[0] >= this.score[1] ? 0 : 1) : -1; }
    const c = [[...this.P.values()].filter((p) => p.t0 === 0 && !p.gone).length, [...this.P.values()].filter((p) => p.t0 === 1 && !p.gone).length];
    if (c[0] === 0 && c[1] === 0) return this.score[0] >= this.score[1] ? 0 : 1; if (c[0] === 0) return 1; if (c[1] === 0) return 0; return -1;
  }
  respawn(p) {
    const s = this.spawn(p); p.alive = true; p.hp = 100; p.jailed = false; p.respAt = 0; p.inv = now() + 2500; if (p.bot) this.resetBot(p); this.fullAmmo(p); this.place(p, s);
    this.io.emit("resp", { i: p.id, x: r2(s.x), z: r2(s.z), yaw: r2(s.yaw), t: p.t });
  }

  /* ---------- fim de rodada ---------- */
  count(f) { let n = 0; for (const p of this.P.values()) if (!p.gone && f(p)) n++; return n; }
  checkEnd(timeout) {
    let w = -2; const g = this.gm, K = this.kills;
    if (g === GM.CLASSIC) { const goal = 3 + 2 * this.size; if (K[0] >= goal || K[1] >= goal) w = K[0] > K[1] ? 0 : K[1] > K[0] ? 1 : -1; else if (timeout) w = K[0] > K[1] ? 0 : K[1] > K[0] ? 1 : -1; }
    else if (g === GM.KO) { const a = this.count((p) => p.t === 0 && p.alive), b = this.count((p) => p.t === 1 && p.alive); if (!a || !b) w = a ? 0 : b ? 1 : -1; else if (timeout) w = a > b ? 0 : b > a ? 1 : -1; }
    else if (g === GM.INFECT) { const a = this.count((p) => p.t === 0), b = this.count((p) => p.t === 1); if (!a || !b) w = a ? 0 : b ? 1 : -1; else if (timeout) w = a > b ? 0 : b > a ? 1 : -1; }
    else if (g === GM.FLAG) {
      const C = this.caps; if (C[0] >= CAP_GOAL || C[1] >= CAP_GOAL) w = C[0] > C[1] ? 0 : C[1] > C[0] ? 1 : -1;
      else if (timeout) w = C[0] > C[1] ? 0 : C[1] > C[0] ? 1 : -1;
    }
    if (w !== -2) this.endRound(w);
  }
  endRound(w) {
    if (w >= 0) this.score[w]++; this.phase = "end"; this.phaseEnd = now() + END_T * 1000; this.io.emit("end", { w, s: this.score, r: this.round });
  }
  afterEnd() {
    const need = Math.ceil(this.rounds / 2), [a, b] = this.score;
    if (Math.max(a, b) >= need || (this.round >= this.rounds && a !== b)) return this.endMatch(a > b ? 0 : 1);
    if (this.round >= this.rounds + 3) return this.endMatch(a > b ? 0 : b > a ? 1 : ((this.gm === GM.FLAG ? this.totalCaps[0] >= this.totalCaps[1] : this.totalKills[0] >= this.totalKills[1]) ? 0 : 1));
    this.startRound(this.round + 1);
  }
  endMatch(w) {
    if (this.over) return; this.over = true; this.phase = "over";
    const stats = [...this.P.values()].map((p) => ({ id: p.id, n: p.n, t: p.t0, k: p.k, d: p.d, hs: p.hs, c: p.cap }));
    this.io.emit("over", { w, s: this.score, st: stats });
    if (!this.hasBots) this.io.save({ gm: this.gm, size: this.size, rounds: this.rounds, score: this.score, winner: w, players: stats });
    this.io.done();
  }

  /* ---------- jogadores ---------- */
  drop(id) { const p = this.P.get(id); if (p && !p.out) { p.out = true; p.outAt = now(); if (p.carry >= 0) { this.flag[p.carry] = null; p.carry = -1; if (this.gm === GM.FLAG) this.sendFlags(); } } }
  back(id) { const p = this.P.get(id); if (p && !p.gone) { p.out = false; } }

  onPos(id, a) {
    const p = this.P.get(id); if (!p || p.gone || this.phase === "idle" || !Array.isArray(a) || a.length < 8 || !a.slice(0, 11).every(fin)) return;
    const t = now(); p.yaw = a[3]; p.pitch = Math.max(-1.6, Math.min(1.6, a[4]));
    if (!p.alive || p.jailed || t < p.grace) { this.relay(p); return; }
    const x = a[0], y = a[1], z = a[2], L = ARENA;
    const dt = Math.max(.03, Math.min(1.5, (t - p.lastP) / 1000)), maxd = 9.5 * dt + 1.3;
    const [cx, cz] = collideCols(this.cols, x, z, y, .4);
    const bad = Math.abs(x) > L || Math.abs(z) > L || y < -.2 || y > 3.2 || Math.hypot(x - p.x, z - p.z) > maxd || Math.hypot(cx - x, cz - z) > .55 || (this.phase !== "fight" && Math.hypot(x - p.x, z - p.z) > .6);
    if (bad) { if (t - p.lastFix > 250) { p.lastFix = t; this.io.emit("fix", { x: r2(p.x), y: r2(p.y), z: r2(p.z) }, p.id); } return; }
    p.x = x; p.y = y; p.z = z; p.lastP = t; p.w = a[5] | 0; p.vx = a[6]; p.vz = a[7]; p.ground = a[9] ? 1 : 0; p.cr = a[11] === 1 ? 1 : 0;
    p.hist.push({ t, x, y, z }); while (p.hist.length && t - p.hist[0].t > HIST_MS * 2) p.hist.shift();
    this.relay(p);
  }
  relay(p) { this.io.emit("p", { i: p.id, a: [r2(p.x), r2(p.y), r2(p.z), r2(p.yaw), r2(p.pitch), p.w, r2(p.vx), r2(p.vz), p.alive ? 1 : 0, p.ground, this.round, p.cr ? 1 : 0] }, null, p.id); }

  onWeapon(id, w) { const p = this.P.get(id); if (!p || !(w >= 0 && w < WEAPONS.length)) return; if (p.w !== (w | 0)) { p.w = w | 0; p.relEnd = 0; } }
  onReload(id, g) {
    const p = this.P.get(id); if (g) { if (!p || !p.alive || p.jailed || p.grRelEnd || p.gr >= GRENADE.count) return; p.grRelEnd = now() + GRENADE.rel * 1000; return; }
    if (!p || !p.alive || p.jailed || p.relEnd) return; const W = this.wp(p, p.w); if (p.ammo[p.w] >= W.mag) return; p.relEnd = now() + W.rel * 1000; }

  onFire(id, d) {
    const p = this.P.get(id); if (!p || this.phase !== "fight" || !p.alive || p.jailed || !d || !Array.isArray(d.d) || d.d.length < 3 || !d.d.every(fin)) return;
    const w = d.w | 0; if (!(w >= 0 && w < WEAPONS.length)) return; if (p.w !== w) { p.w = w; p.relEnd = 0; }
    const W = this.wp(p, w), wid = p.eq[w] || 'b' + w, t = now(); if (t < p.cd - 60) return;
    if (p.relEnd && t < p.relEnd - 120) return; if (p.ammo[w] <= 0) { this.onReload(id); return; }
    p.ammo[w]--; p.cd = t + W.rate * 1000; if (p.ammo[w] <= 0) p.relEnd = t + W.rel * 1000;
    const eye = { x: p.x, y: p.y + 1.65, z: p.z }; let o = eye;
    if (Array.isArray(d.o) && d.o.length >= 3 && d.o.every(fin) && Math.hypot(d.o[0] - eye.x, d.o[1] - eye.y, d.o[2] - eye.z) < 2.2) o = { x: d.o[0], y: d.o[1], z: d.o[2] };
    let dl = Math.hypot(d.d[0], d.d[1], d.d[2]); if (dl < .01) return; const dir = { x: d.d[0] / dl, y: d.d[1] / dl, z: d.d[2] / dl };
    let rx = dir.z, rz = -dir.x; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl; // direita = dir x cima
    const R = { x: rx, y: 0, z: rz }, U = { x: R.y * dir.z - R.z * dir.y, y: R.z * dir.x - R.x * dir.z, z: R.x * dir.y - R.y * dir.x };
    const sm = p.bot ? .5 : d.a && w !== 3 ? .25 : 1, sp = W.spread * sm * (W.pel > 1 ? 1.4 : 1);
    const ends = [], hits = new Map(), tN = t, victims = [...this.P.values()].filter((q) => q.alive && !q.jailed && !q.gone && q.t !== p.t && q.id !== p.id);
    for (let i = 0; i < W.pel; i++) {
      const sx = (Math.random() - .5) * 2 * sp, sy = (Math.random() - .5) * 2 * sp;
      let dx = dir.x + R.x * sx + U.x * sy, dy = dir.y + R.y * sx + U.y * sy, dz = dir.z + R.z * sx + U.z * sy; const l = Math.hypot(dx, dy, dz); dx /= l; dy /= l; dz /= l; const D = { x: dx, y: dy, z: dz };
      const wh = rayCols(this.cols, o, D, W.range); let tt = wh ? wh.t : W.range, tgt = null, hs = false;
      for (const q of victims) {
        // compensação de lag: testa as posições dos últimos ~450 ms
        const samples = [{ x: q.x, y: q.y, z: q.z }]; for (const h of q.hist) if (tN - h.t <= HIST_MS) samples.push(h);
        const k = q.cr ? .72 : 1; for (const s of samples) {
          const th = raySphere(o, D, { x: s.x, y: s.y + 1.64 * k, z: s.z }, .3), tb = raySphere(o, D, { x: s.x, y: s.y + 1.0 * k, z: s.z }, .55);
          if (th > 0 && th < tt) { tt = th; tgt = q; hs = true; } else if (tb > 0 && tb < tt && !(tgt === q && hs)) { tt = tb; tgt = q; hs = false; }
        }
      }
      const ex = o.x + D.x * tt, ey = o.y + D.y * tt, ez = o.z + D.z * tt;
      if (tgt) { let dm = W.dmg * (hs ? W.hs : 1) * (p.dmgMul || 1); if (w === 3) dm *= Math.max(.25, Math.min(1, 1 - (tt - 8) / 18)); const h = hits.get(tgt.id) || { q: tgt, d: 0, hs: false }; h.d += dm; h.hs = h.hs || hs; hits.set(tgt.id, h); ends.push([r2(ex), r2(ey), r2(ez), 0, 0, 0, 2]); }
      else if (wh) ends.push([r2(ex), r2(ey), r2(ez), r2(wh.n[0]), r2(wh.n[1]), r2(wh.n[2]), 1]);
      else ends.push([r2(ex), r2(ey), r2(ez), 0, 0, 0, 0]);
    }
    this.io.emit("shot", { i: p.id, w, o: [r2(o.x), r2(o.y), r2(o.z)], e: ends }, null, p.id);
    for (const h of hits.values()) {
      const q = h.q; if (q.inv > t) continue; const dm = Math.round(h.d), sa = this.absorb(q, dm); this.cancelHeal(q);
      this.io.emit("hit", { i: p.id, to: q.id, d: dm, hs: h.hs ? 1 : 0, hp: q.hp, sh: q.sh, sa, v: wid });
      if (q.hp <= 0) this.kill(q, p, h.hs, wid, dm);
    }
  }


  /* ---------- IAs (rodam aqui no servidor, usam a mesma colisão/tiro dos jogadores) ---------- */
  resetBot(p) { p.b = { vis: null, tgt: null, reactT: 0, seen: 9, strafe: 1, strafeT: 0, goal: null, goalT: 0, lx: p.x, lz: p.z, stuckT: 0, detour: 0, detourT: 0, last: null, losT: Math.random() * .15, burst: 4, nextFire: 0, relT: 0 }; p.vx = 0; p.vz = 0; }
  tickBots(t, dt) {
    const foes = [...this.P.values()].filter((q) => q.alive && !q.jailed && !q.gone);
    for (const p of this.P.values()) {
      if (!p.bot || !p.alive || p.jailed) continue;
      try { this.think(p, t, dt, foes); } catch (e) { console.error("bot", e); }
      p.hist.push({ t, x: p.x, y: 0, z: p.z }); while (p.hist.length && t - p.hist[0].t > HIST_MS * 2) p.hist.shift();
      if (!p.relT || t - p.relT >= 66) { p.relT = t; p.lastP = t; this.relay(p); }
    }
  }
  los(eye, e) { const dx = e.x - eye.x, dy = e.y + (e.cr ? .8 : 1.15) - eye.y, dz = e.z - eye.z, l = Math.hypot(dx, dy, dz) || 1; return !rayCols(this.cols, eye, { x: dx / l, y: dy / l, z: dz / l }, l); }
  think(p, t, dt, foes) {
    const D = this.D || AI_DIFF.normal, b = p.b, W = this.wp(p, p.w), eye = { x: p.x, y: 1.55, z: p.z };
    const enemies = foes.filter((q) => q.t !== p.t);
    b.losT -= dt; let vis = b.vis && b.vis.alive && !b.vis.jailed && b.vis.t !== p.t ? b.vis : null, bd = vis ? Math.hypot(vis.x - p.x, vis.z - p.z) : 1e9;
    if (b.losT <= 0) { b.losT = .12 + Math.random() * .08; vis = null; bd = 1e9; for (const e of enemies) { const d = Math.hypot(e.x - p.x, e.z - p.z); if (d < D.sight && d < bd && this.los(eye, e)) { vis = e; bd = d; } } b.vis = vis; }
    if (vis) { if (b.tgt !== vis) { b.tgt = vis; b.reactT = D.react * (.7 + Math.random() * .6); } b.seen = 0; b.last = { x: vis.x, z: vis.z }; } else { b.seen += dt; if (b.seen > 3) b.tgt = null; }
    let want = p.yaw; if (vis) { want = Math.atan2(-(vis.x - p.x), -(vis.z - p.z)); p.pitch = lerp(p.pitch, Math.atan2(1.1 - 1.55, bd), .2); }
    let obj = null; // Barra Bandeira: objetivo da IA (levar a bandeira pra casa / perseguir quem roubou a nossa / roubar a deles)
    if (this.gm === GM.FLAG) {
      const car = this.flag[p.t] != null ? this.P.get(this.flag[p.t]) : null;
      if (p.carry >= 0) obj = { x: FLAG_POS[p.t][0], z: FLAG_POS[p.t][1], carry: 1 };
      else if (car && car.alive && car.t !== p.t) obj = { x: car.x, z: car.z };
      else if (p.role !== "def") obj = { x: FLAG_POS[1 - p.t][0], z: FLAG_POS[1 - p.t][1] };
    }
    let mx = 0, mz = 0, moving = false;
    if (vis && !(obj && (obj.carry || bd > 9))) {
      const dx = vis.x - p.x, dz = vis.z - p.z, d = Math.hypot(dx, dz) || 1, nx = dx / d, nz = dz / d, pref = [28, 11, 16, 6][p.w], fwd = d > pref * 1.25 ? 1 : d < pref * .6 ? -1 : 0;
      b.strafeT -= dt; if (b.strafeT <= 0) { b.strafe = Math.random() < .15 ? 0 : (Math.random() < .5 ? -1 : 1); b.strafeT = .6 + Math.random() * 1.4; }
      mx = nx * fwd - nz * b.strafe; mz = nz * fwd + nx * b.strafe;
    } else if (obj) {
      const dx = obj.x - p.x, dz = obj.z - p.z, d = Math.hypot(dx, dz) || 1; mx = dx / d; mz = dz / d;
      if (vis) { b.strafeT -= dt; if (b.strafeT <= 0) { b.strafe = Math.random() < .3 ? 0 : (Math.random() < .5 ? -1 : 1); b.strafeT = .5 + Math.random() * 1.1; } if (!obj.carry || d > 4) { const sx = -mz * b.strafe * .45, sz = mx * b.strafe * .45; mx += sx; mz += sz; } }
      else want = Math.atan2(-mx, -mz);
    } else {
      b.goalT -= dt; const tg = b.tgt && b.last ? b.last : b.goal;
      if (!tg || b.goalT <= 0 || Math.hypot(tg.x - p.x, tg.z - p.z) < 1.6) { const fz = p.t === 0 ? 1 : -1; b.goal = this.gm === GM.FLAG && p.role === "def" ? { x: clamp(FLAG_POS[p.t][0] + rnd(-9, 9), -26, 26), z: clamp(FLAG_POS[p.t][1] + (p.t === 0 ? 1 : -1) * rnd(0, 7), -27, 27) } : Math.random() < .65 ? { x: rnd(-24, 24), z: fz * rnd(-4, 26) } : { x: rnd(-26, 26), z: rnd(-26, 26) }; b.goalT = 5 + Math.random() * 5; if (b.tgt && b.seen > 1.5) b.tgt = null; }
      const g = b.tgt && b.last ? b.last : b.goal, dx = g.x - p.x, dz = g.z - p.z, d = Math.hypot(dx, dz) || 1; mx = dx / d; mz = dz / d; want = Math.atan2(-mx, -mz);
    }
    if (b.detourT > 0) { b.detourT -= dt; const q = mx; mx = -mz * b.detour; mz = q * b.detour; }
    const ml = Math.hypot(mx, mz); if (ml > .01) { mx /= ml; mz /= ml; moving = true; }
    p.yaw += clamp(angDiff(p.yaw, want), -D.turn * dt, D.turn * dt);
    const k = 1 - Math.exp(-10 * dt); p.vx = lerp(p.vx, mx * D.spd, k); p.vz = lerp(p.vz, mz * D.spd, k);
    const [cx, cz] = collideCols(this.cols, p.x + p.vx * dt, p.z + p.vz * dt, 0, .4); p.x = clamp(cx, -ARENA + .5, ARENA - .5); p.z = clamp(cz, -ARENA + .5, ARENA - .5); p.y = 0; p.ground = 1; p.cr = 0;
    b.stuckT += dt; if (b.stuckT > .7) { if (moving && Math.hypot(p.x - b.lx, p.z - b.lz) < .5) { b.detour = Math.random() < .5 ? -1 : 1; b.detourT = .8 + Math.random() * .8; b.goal = null; } b.lx = p.x; b.lz = p.z; b.stuckT = 0; }
    if (vis && b.tgt === vis) {
      b.reactT -= dt;
      if (b.reactT <= 0 && t >= b.nextFire && !p.relEnd && Math.abs(angDiff(p.yaw, want)) < .1) {
        const hy = Math.random() < D.head ? (vis.cr ? 1.22 : 1.64) : (vis.cr ? .8 : 1.05), er = D.err * (1 + bd / 25), ex = (Math.random() - .5) * 2 * er, ey = (Math.random() - .5) * 2 * er;
        const dx = vis.x - p.x, dy = vis.y + hy - 1.65, dz = vis.z - p.z, l = Math.hypot(dx, dy, dz) || 1;
        this.onFire(p.id, { w: p.w, d: [dx / l + ex, dy / l + ey, dz / l + ex * .5] });
        b.nextFire = t + W.rate * D.rate * (.9 + Math.random() * .4) * 1000; b.burst--;
        if (b.burst <= 0 && W.rate < .3) { b.nextFire += (.3 + Math.random() * .5) * D.rate * 1000; b.burst = 3 + Math.floor(Math.random() * 5); }
      }
    }
  }

  /* aplica dano: o escudo absorve primeiro; devolve quanto o escudo absorveu */
  absorb(q, dm) { const a = Math.min(q.sh || 0, dm); q.sh = (q.sh || 0) - a; q.hp = Math.max(0, q.hp - (dm - a)); return a; }
  cancelHeal(q) { if (q.healEnd) { q.healEnd = 0; this.io.emit("mkc", { i: q.id }, q.id); } }
  onMed(id) { const p = this.P.get(id); if (!p || this.phase !== "fight" || !p.alive || p.jailed || p.healEnd || !(p.kits > 0) || p.hp >= 100) return; p.healEnd = now() + 2000; }
  onGrenade(id, d) {
    const p = this.P.get(id); if (!p || this.phase !== "fight" || !p.alive || p.jailed || !(p.gr > 0) || !d || !Array.isArray(d.d) || d.d.length < 3 || !d.d.every(fin)) return;
    const t = now(); if (p.grRelEnd && t >= p.grRelEnd - 120) { p.gr = GRENADE.count; p.grRelEnd = 0; }
    if (p.grRelEnd || p.gr <= 0 || t < p.grCd) return; const l = Math.hypot(d.d[0], d.d[1], d.d[2]); if (l < .01) return;
    p.gr--; p.grCd = t + GRENADE.cd * 1000;
    const g = { k: ++this.gid, owner: p.id, t0: t, x: p.x + d.d[0] / l * .5, y: p.y + (p.cr ? 1.05 : 1.6), z: p.z + d.d[2] / l * .5, vx: d.d[0] / l * GRENADE.speed, vy: d.d[1] / l * GRENADE.speed + 3, vz: d.d[2] / l * GRENADE.speed };
    this.gren.push(g); this.io.emit("gr", { k: g.k, i: p.id, o: [r2(g.x), r2(g.y), r2(g.z)], v: [r2(g.vx), r2(g.vy), r2(g.vz)] });
  }
  stepGren(t) {
    for (let i = this.gren.length - 1; i >= 0; i--) {
      const g = this.gren[i]; stepGrenade(g, .05, this.cols); if (t - g.t0 < GRENADE.fuse * 1000) continue;
      this.gren.splice(i, 1); this.io.emit("gx", { k: g.k, x: r2(g.x), y: r2(g.y), z: r2(g.z) });
      const ow = this.P.get(g.owner), c = { x: g.x, y: g.y + .3, z: g.z };
      for (const q of [...this.P.values()]) {
        if (!q.alive || q.jailed || q.gone || !ow || q.t === ow.t || q.inv > t) continue;
        const tx = q.x - c.x, ty = q.y + 1.0 - c.y, tz = q.z - c.z, dist = Math.hypot(tx, ty, tz); if (dist > GRENADE.radius) continue;
        const wl = rayCols(this.cols, c, { x: tx / dist, y: ty / dist, z: tz / dist }, dist); if (wl && wl.t < dist - .4) continue;
        const dm = Math.round(GRENADE.dmg * (1 - .7 * dist / GRENADE.radius)); const sa = this.absorb(q, dm); this.cancelHeal(q);
        this.io.emit("hit", { i: ow.id, to: q.id, d: dm, hs: 0, hp: q.hp, sh: q.sh, sa, v: "gren" }); if (q.hp <= 0) this.kill(q, ow, false, "gren", dm);
      }
    }
  }

  kill(v, by, hs, wid, dm) {
    if (!v.alive) return; const g = this.gm, t = now();
    v.alive = false; v.d++; if (by && by.t !== v.t) { by.k++; if (hs) by.hs++; this.totalKills[by.t]++; if (g === GM.CLASSIC) this.kills[by.t]++; }
    this.io.emit("dead", { i: v.id, by: by ? by.id : "", hs: hs ? 1 : 0, kl: this.kills, wv: wid || "", d: dm | 0 });
    if (v.carry >= 0) { this.flag[v.carry] = null; v.carry = -1; if (g === GM.FLAG) this.sendFlags(); }
    if (g === GM.CLASSIC) v.respAt = t + 4000;
    else if (g === GM.INFECT) { v.t = 1 - v.t; v.respAt = t + 3000; this.io.emit("tm", { i: v.id, t: v.t }); }
    else if (g === GM.FLAG) v.respAt = t + 3000;
  }
  jail(v) {
    const jp = JAIL_POS[v.t], idx = [...this.P.values()].filter((q) => q.jailed && q.t === v.t).length, a = idx * 1.7;
    v.alive = true; v.hp = 100; v.sh = SHIELD; v.jailed = true; v.respAt = 0; v.x = jp[0] + Math.cos(a) * (idx ? 1.4 : 0); v.z = jp[1] + Math.sin(a) * (idx ? 1.4 : 0); v.y = 0; v.hist.length = 0; v.grace = now() + 700;
    this.io.emit("jail", { i: v.id, x: r2(v.x), z: r2(v.z) });
  }
  tickFlag() {
    const all = [...this.P.values()];
    for (const f of [0, 1]) {
      const fp = FLAG_POS[f];
      if (this.flag[f] == null) {
        for (const p of all) if (p.t === 1 - f && p.alive && !p.jailed && !p.out && p.carry < 0 && Math.hypot(p.x - fp[0], p.z - fp[1]) < 1.9) { this.flag[f] = p.id; p.carry = f; this.sendFlags(); this.io.emit("ev", { k: "take", i: p.id }); break; }
      } else {
        const p = this.P.get(this.flag[f]); if (!p || !p.alive || p.jailed || p.out) { if (p) p.carry = -1; this.flag[f] = null; this.sendFlags(); continue; }
        const hp = FLAG_POS[p.t]; if (Math.hypot(p.x - hp[0], p.z - hp[1]) < 3) { this.caps[p.t]++; this.totalCaps[p.t]++; p.cap++; p.carry = -1; this.flag[f] = null; this.sendFlags(); this.io.emit("ev", { k: "cap", i: p.id, t: p.t }); }
      }
    }
  }
}
