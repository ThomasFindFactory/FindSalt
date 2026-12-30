-- FindSalt push-motor (Cloudflare Workers + D1) – skema
-- Svarer til server/push.json (abonnenter) og server/push-state.json (status mellem kørsler) fra PHP-versionen.
-- Oprettes med: wrangler d1 execute findsalt-push --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS subs (
  id           TEXT PRIMARY KEY,   -- sha256(endpoint), de første 32 tegn – samme som p_id() i push.php
  endpoint     TEXT NOT NULL,
  omr          TEXT NOT NULL,      -- JSON-array af områdenavne, fx ["Hørsholm","Statsveje"]
  email        TEXT NOT NULL,
  glat         INTEGER NOT NULL DEFAULT 0,   -- 0/1
  saltes       INTEGER NOT NULL DEFAULT 0,
  morgen       INTEGER NOT NULL DEFAULT 0,
  daglig       INTEGER NOT NULL DEFAULT 0,
  tider        TEXT NOT NULL DEFAULT '[]',   -- JSON-array, fx ["07:00","16:30"]
  tider_sendt  TEXT NOT NULL DEFAULT '{}',   -- JSON-objekt {tid: "YYYY-MM-DD"}
  morgen_sendt TEXT NOT NULL DEFAULT '',     -- "YYYY-MM-DD" eller ""
  sendt        TEXT NOT NULL DEFAULT '{}',   -- JSON-objekt {nøgle: unix-tid} – dedup af allerede sendte varsler
  besked       TEXT,                         -- JSON {titel, tekst, tid, url} – seneste besked, hentes af service workeren
  test_sendt   TEXT NOT NULL DEFAULT '[]',   -- JSON-array af unix-tider, højst 3 pr. time (a=test)
  -- kolonnerne dage, nyt og daglig_sendt kommer fra migrations/0001 (køres automatisk ved udgivelse)
  oprettet     TEXT NOT NULL,
  opdateret    TEXT NOT NULL
);

-- Status mellem kørsler (svarer til push-state.json): én række pr. nøgle, simplere end et separat skema.
CREATE TABLE IF NOT EXISTS kv_state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
