// Código compartilhado entre o servidor (src/) e o jogo (public/index.html).
// Edite SÓ aqui e rode `node tools/sync.mjs` para copiar para dentro do index.html.
// (o bloco entre @@SHARED-START e @@SHARED-END do index.html é gerado a partir deste arquivo)

export const ARENA = 31;
export const BASE_Z = ARENA - 2.6;
export const FLAG_POS = [[0, -BASE_Z], [0, BASE_Z]];       // bandeira do time t fica na base do time t
export const JAIL_POS = [[-17, BASE_Z], [17, -BASE_Z]];    // prisioneiros do time t ficam na base inimiga
export const WEAPONS = [
  { id: 'sniper', n: 'PAINT SNIPER',  dmg: 80, rate: 1.4,  mag: 5,  rel: 2.6, spread: 0,     pel: 1, zoom: 22, range: 300, hs: 1 },
  { id: 'smg',    n: 'PAINT SMG',     dmg: 11,  rate: 0.07, mag: 45, rel: 1.9, spread: 0.045, pel: 1, zoom: 62, range: 90,  hs: 1.5 },
  { id: 'rifle',  n: 'PAINT RIFLE',   dmg: 26,  rate: 0.16, mag: 25, rel: 2.0, spread: 0.014, pel: 1, zoom: 55, range: 160, hs: 1.6 },
  { id: 'shotgun',n: 'PAINT SHOTGUN', dmg: 12,  rate: 0.85, mag: 6,  rel: 2.4, spread: 0.075, pel: 9, zoom: 70, range: 30,  hs: 1.3 },
];
/* Armas da loja: cada uma troca os números da sua classe (cls = índice em WEAPONS).
   Servidor e jogo usam esta MESMA tabela, então dano, cadência e pente valem de verdade. */
export const SHOP_STATS = {
  svd:    { cls: 0, n: 'DRAGUNOV SVD',  dmg: 58,  rate: 0.65, mag: 10, rel: 3.0, spread: 0.004, range: 260, hs: 1.3 },
  awm:    { cls: 0, n: 'AWM',           dmg: 90,  rate: 1.3,  mag: 5,  rel: 2.4, spread: 0,     range: 320, hs: 1.15 },
  barrett:{ cls: 0, n: 'BARRETT M82',   dmg: 120, rate: 1.9,  mag: 5,  rel: 3.4, spread: 0,     range: 350, hs: 1 },
  uzi:    { cls: 1, n: 'UZI',           dmg: 9,   rate: 0.055,mag: 32, rel: 1.5, spread: 0.06,  range: 70,  hs: 1.4 },
  mp5:    { cls: 1, n: 'MP5',           dmg: 12,  rate: 0.075,mag: 30, rel: 1.8, spread: 0.035, range: 90,  hs: 1.5 },
  smt:    { cls: 1, n: 'SMT',           dmg: 14,  rate: 0.085,mag: 40, rel: 2.0, spread: 0.03,  range: 105, hs: 1.6 },
  m16:    { cls: 2, n: 'M-16',          dmg: 25,  rate: 0.14, mag: 30, rel: 2.0, spread: 0.016, range: 160, hs: 1.6 },
  ak47:   { cls: 2, n: 'AK-47',         dmg: 33,  rate: 0.16, mag: 30, rel: 2.3, spread: 0.022, range: 150, hs: 1.5 },
  ar16:   { cls: 2, n: 'AR-16',         dmg: 27,  rate: 0.115,mag: 35, rel: 1.8, spread: 0.01,  range: 175, hs: 1.7 },
  rem800: { cls: 3, n: 'REMINGTON 800', dmg: 14,  rate: 1.0,  mag: 6,  rel: 2.6, spread: 0.065, range: 32,  hs: 1.3, pel: 8 },
  m4s:    { cls: 3, n: 'M4',            dmg: 12,  rate: 0.6,  mag: 7,  rel: 2.4, spread: 0.08,  range: 28,  hs: 1.3, pel: 9 },
  aa12:   { cls: 3, n: 'AA-12',         dmg: 8,   rate: 0.22, mag: 20, rel: 3.0, spread: 0.095, range: 24,  hs: 1.2, pel: 8 },
};
export const weaponFor = (w, v) => { const b = WEAPONS[w], s = SHOP_STATS[v]; return s && s.cls === w ? { ...b, ...s } : b; };


export function mulberry32(a) { return function () { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/* Gera os obstáculos do mapa (igual no servidor e no cliente). `ci` = índice da cor, `ti` = índice do tema.
   Colisão: t:'b' caixa (hx,hz,h) | t:'c' cilindro (r,h). `vr` = raio visual (dorito). */
export function genCols(seed, nThemes, nColors) {
  const rng = mulberry32(seed), TAU2 = Math.PI * 2;
  const ti = Math.floor(rng() * nThemes), cols = [];
  cols.push({ t: 'b', k: 'box', x: 0, z: 0, hx: 1.2, hz: 1.2, h: 1.5, ci: Math.floor(rng() * nColors) });
  const N = 16 + Math.floor(rng() * 5);
  const add = (o) => {
    for (const c of cols) { const d = Math.hypot(c.x - o.x, c.z - o.z); if (d < (c.r || Math.max(c.hx, c.hz)) + (o.r || Math.max(o.hx, o.hz)) + 1.4) return false; }
    cols.push(o); return true;
  };
  for (let n = 0, tries = 0; n < N && tries < 500; tries++) {
    const x = (rng() * 2 - 1) * 27, z = -3 - rng() * 21, r = rng(), ci = Math.floor(rng() * nColors); let o;
    if (r < .14) { const s = .55 + rng() * .25; o = { t: 'b', k: 'crate', x, z, hx: s, hz: s, h: 1.1 + rng() * .2, ci }; }
    else if (r < .27) o = { t: 'b', k: 'box', x, z, hx: .6 + rng() * .5, hz: .6 + rng() * .5, h: 1.1 + rng() * .5, ci };
    else if (r < .43) o = rng() < .5 ? { t: 'b', k: 'wall', x, z, hx: 2 + rng() * 1.2, hz: .32, h: 2.2, ci } : { t: 'b', k: 'wall', x, z, hx: .32, hz: 2 + rng() * 1.2, h: 2.2, ci };
    else if (r < .55) o = { t: 'c', k: 'cyl', x, z, r: .5, h: 1.05, ci };
    else if (r < .68) o = { t: 'c', k: 'cyl', x, z, r: .75 + rng() * .3, h: 1.9 + rng() * .5, cone: rng() < .6, ci };
    else if (r < .84) { const rr = 1.0 + rng() * .35; o = { t: 'c', k: 'dorito', x, z, r: rr * .78, vr: rr, h: 2.2 + rng() * .3, rot: rng() * TAU2, ci }; }
    else if (r < .93) o = { t: 'c', k: 'barrel', x, z, r: .44, h: 1.0, ci };
    else o = { t: 'c', k: 'tires', x, z, r: .56, h: .95, ci };
    if (add(o)) { cols.push({ ...o, x: -o.x, z: -o.z, rot: (o.rot || 0) + Math.PI }); n++; }
  }
  return { cols, ti };
}

/* Empurra o ponto (x,z) para fora dos obstáculos e mantém dentro da arena */
export function collideCols(cols, x, z, y, r = .4) {
  for (const c of cols) {
    if (y > c.h - .08) continue;
    if (c.t === 'c') { const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz), m = r + c.r; if (d < m) { const k = (m - d) / (d || 1); x += (dx || 1) * k; z += dz * k; } }
    else { const nx = Math.max(c.x - c.hx, Math.min(c.x + c.hx, x)), nz = Math.max(c.z - c.hz, Math.min(c.z + c.hz, z)), dx = x - nx, dz = z - nz, d = Math.hypot(dx, dz);
      if (d < r) { if (d > .0001) { const k = (r - d) / d; x += dx * k; z += dz * k; } else { const px = c.hx - Math.abs(x - c.x), pz = c.hz - Math.abs(z - c.z); if (px < pz) x += (x > c.x ? 1 : -1) * (px + r); else z += (z > c.z ? 1 : -1) * (pz + r); } } }
  }
  const L = ARENA - r; return [Math.max(-L, Math.min(L, x)), Math.max(-L, Math.min(L, z))];
}

/* Raio contra o cenário (obstáculos + chão). o,d = {x,y,z}. Devolve {t, n:[x,y,z]} ou null. */
export function rayCols(cols, o, d, tmax) {
  let best = tmax, bn = null;
  if (d.y < -1e-6) { const t = -o.y / d.y; if (t > 0 && t < best) { best = t; bn = [0, 1, 0]; } }
  for (const c of cols) {
    if (c.t === 'b') {
      let t0 = 0, t1 = best, nrm = null;
      const ax = [[o.x, d.x, c.x - c.hx, c.x + c.hx, 0], [o.y, d.y, 0, c.h, 1], [o.z, d.z, c.z - c.hz, c.z + c.hz, 2]];
      let ok = true;
      for (const [oo, dd, lo, hi, k] of ax) {
        if (Math.abs(dd) < 1e-9) { if (oo < lo || oo > hi) { ok = false; break; } continue; }
        let ta = (lo - oo) / dd, tb = (hi - oo) / dd, s = -1; if (ta > tb) { const q = ta; ta = tb; tb = q; s = 1; }
        if (ta > t0) { t0 = ta; nrm = [0, 0, 0]; nrm[k] = s; } if (tb < t1) t1 = tb; if (t0 > t1) { ok = false; break; }
      }
      if (ok && nrm && t0 > 0 && t0 < best) { best = t0; bn = nrm; }
    } else {
      const R = c.vr || c.r, ox = o.x - c.x, oz = o.z - c.z, a = d.x * d.x + d.z * d.z; if (a < 1e-9) continue;
      const b = ox * d.x + oz * d.z, cc = ox * ox + oz * oz - R * R, disc = b * b - a * cc; if (disc < 0) continue;
      const t = (-b - Math.sqrt(disc)) / a; if (t <= 0 || t >= best) continue;
      const y = o.y + d.y * t; if (y < 0 || y > c.h) continue;
      const hx = o.x + d.x * t - c.x, hz = o.z + d.z * t - c.z, l = Math.hypot(hx, hz) || 1; best = t; bn = [hx / l, 0, hz / l];
    }
  }
  return bn ? { t: best, n: bn } : null;
}

/* Raio contra esfera (centro c, raio r). Devolve distância ou -1 */
export function raySphere(o, d, c, r) { const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z, b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - r * r, disc = b * b - cc; if (disc < 0) return -1; const t = -b - Math.sqrt(disc); return t > 0 ? t : -1; }

/* Granada de tinta: física simples (igual no servidor e no jogo) */
export const GRENADE = { fuse: 1.9, radius: 5.5, dmg: 90, speed: 15, count: 2, cd: 0.8, rel: 4 };
export function stepGrenade(g, dt, cols) {
  g.vy -= 18 * dt; let nx = g.x + g.vx * dt, nz = g.z + g.vz * dt; g.y += g.vy * dt;
  const [cx, cz] = collideCols(cols, nx, nz, g.y, .16);
  if (Math.abs(cx - nx) > 1e-6 || Math.abs(cz - nz) > 1e-6) { g.vx *= -.4; g.vz *= -.4; }
  g.x = cx; g.z = cz;
  if (g.y < .16) { g.y = .16; if (g.vy < -1.2) g.vy = -g.vy * .4; else g.vy = 0; g.vx *= .8; g.vz *= .8; }
}
