-- Opcional: o servidor já cria estas tabelas sozinho na primeira vez que é usado.
-- Este arquivo existe só como documentação / para rodar à mão no Console do D1.
CREATE TABLE IF NOT EXISTS players (
  nick TEXT PRIMARY KEY COLLATE NOCASE,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT,
  mode INTEGER NOT NULL,
  rounds INTEGER NOT NULL,
  score0 INTEGER NOT NULL,
  score1 INTEGER NOT NULL,
  winner INTEGER NOT NULL,
  ended_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS match_players (
  match_id INTEGER NOT NULL,
  nick TEXT NOT NULL,
  team INTEGER NOT NULL,
  won INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_players_wins ON players(wins DESC);
