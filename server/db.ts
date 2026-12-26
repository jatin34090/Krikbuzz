import pg from "pg";
import { mkdirSync } from "node:fs";
import { SEED_MATCHES } from "../shared/teams";
import type { Config } from "./config";

export interface Queryable {
  query<T = Record<string, any>>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS matches (
  id text PRIMARY KEY,
  name text NOT NULL,
  venue text NOT NULL,
  home jsonb NOT NULL,
  away jsonb NOT NULL,
  is_loop boolean NOT NULL,
  status text NOT NULL CHECK (status IN ('upcoming', 'live', 'completed')),
  game int NOT NULL DEFAULT 1,
  seq int NOT NULL DEFAULT 0,
  -- The last over that has started. Predictions are checked against these under a row lock.
  cur_innings int NOT NULL DEFAULT 1,
  cur_over int NOT NULL DEFAULT 0,
  lease_owner text,
  lease_until timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE TABLE IF NOT EXISTS balls (
  match_id text NOT NULL REFERENCES matches(id),
  seq int NOT NULL,
  game int NOT NULL,
  innings int NOT NULL,
  over_no int NOT NULL,
  data jsonb NOT NULL,
  commentary text NOT NULL,
  commentary_source text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
CREATE TABLE IF NOT EXISTS predictions (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id),
  game int NOT NULL,
  innings int NOT NULL,
  over_no int NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  bucket int NOT NULL CHECK (bucket BETWEEN 0 AND 2),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  runs int,
  points int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, game, innings, over_no, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_user ON predictions (user_id, match_id);
CREATE TABLE IF NOT EXISTS chat_messages (
  id bigserial PRIMARY KEY,
  match_id text NOT NULL REFERENCES matches(id),
  user_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match ON chat_messages (match_id, id DESC);
CREATE TABLE IF NOT EXISTS innings_summaries (
  match_id text NOT NULL REFERENCES matches(id),
  game int NOT NULL,
  innings int NOT NULL,
  headline text NOT NULL,
  highlights jsonb NOT NULL,
  source text NOT NULL,
  PRIMARY KEY (match_id, game, innings)
);
-- AI-written lines with the names swapped for placeholders, reused when the live quota is spent.
CREATE TABLE IF NOT EXISTS commentary_lines (
  signature text NOT NULL,
  template text NOT NULL,
  PRIMARY KEY (signature, template)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint text NOT NULL,
  match_id text NOT NULL REFERENCES matches(id),
  user_id uuid NOT NULL REFERENCES users(id),
  subscription jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (endpoint, match_id)
);
-- Databases made when a device could follow only one match have the endpoint alone as the key.
DO $$ BEGIN IF (SELECT cardinality(conkey) FROM pg_constraint WHERE conrelid = 'push_subscriptions'::regclass AND contype = 'p') = 1 THEN ALTER TABLE push_subscriptions DROP CONSTRAINT push_subscriptions_pkey, ADD PRIMARY KEY (endpoint, match_id); END IF; END $$;
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);
`;

async function connectPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({ connectionString: url, max: 8, connectionTimeoutMillis: 10_000 });
  pool.on("error", (err) => console.error("[db] idle connection failed:", err.message));
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows as any,
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn({ query: async (sql, params) => (await client.query(sql, params)).rows as any });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch((e) => (broken = e));
        throw err;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** Postgres compiled to WebAssembly: the same SQL runs with nothing to install, for local work and tests. */
async function connectEmbedded(dir: string | null): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (dir) mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir ?? undefined);
  return {
    query: async (sql, params) => (await lite.query(sql, params as any[])).rows as any,
    tx: (fn) => lite.transaction((t) => fn({ query: async (sql, params) => (await t.query(sql, params as any[])).rows as any })) as any,
    close: () => lite.close(),
  };
}

export async function openDb(config: Pick<Config, "databaseUrl" | "embeddedDbDir">): Promise<Db> {
  const db = config.databaseUrl ? await connectPostgres(config.databaseUrl) : await connectEmbedded(config.embeddedDbDir);
  await db.tx(async (q) => {
    // Two instances can boot together; the lock stops their CREATE TABLEs from colliding.
    await q.query("SELECT pg_advisory_xact_lock(727274)");
    for (const statement of SCHEMA.split(/;\s*\n/)) if (statement.trim()) await q.query(statement);
    for (const m of SEED_MATCHES) {
      await q.query(
        `INSERT INTO matches (id, name, venue, home, away, is_loop, status) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING`,
        [m.id, m.name, m.venue, JSON.stringify(m.home), JSON.stringify(m.away), m.loop, m.status],
      );
    }
  });
  return db;
}
