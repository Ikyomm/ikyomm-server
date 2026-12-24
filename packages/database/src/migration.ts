/**
 * IKYOMM database migration runner.
 *
 *   tsx src/migration.ts status   -> show applied / pending / destructive migrations (changes nothing)
 *   tsx src/migration.ts apply    -> apply every pending migration
 *
 * Safety rules (why this file exists):
 *  - DATABASE_URL comes ONLY from the environment. There is no fallback to env/.env files, so a
 *    laptop cannot pick up the production URL by accident.
 *  - Any database that is not local (localhost / 127.0.0.1 / ::1) is refused unless
 *    IKYOMM_ALLOW_REMOTE_MIGRATE=1 is set. Only the production pipeline's migrator sets it.
 *  - "Pending" means: listed in drizzle/meta/_journal.json and its hash is not recorded in
 *    drizzle.__drizzle_migrations. Nothing is skipped because of timestamps.
 *  - Each migration runs in its own transaction. ANY error rolls that migration back and stops
 *    the run with a non-zero exit code. No error is ever ignored.
 *  - A Postgres advisory lock guarantees two runs can never overlap.
 *
 * Exit codes: 0 ok, 1 failure, 2 refused (configuration/safety), 3 lock not acquired.
 * `status --json` prints one JSON object (used by the deploy pipeline).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConnectionOptions } from "node:tls";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { Client } from "pg";

const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";
const LOCK_KEY = 7_311_420_051; // arbitrary constant: "ikyomm migrations" advisory lock id
const LOCK_WAIT_MS = 120_000;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Statements that can destroy or rewrite existing data. Any match pauses the pipeline for approval. */
const DESTRUCTIVE_PATTERNS: Array<[RegExp, string]> = [
  // DROP INDEX / DROP CONSTRAINT are not listed: they remove no data and drizzle uses them
  // routinely to re-create foreign keys and indexes.
  [/\bDROP\s+(TABLE|SCHEMA|COLUMN|VIEW|MATERIALIZED\s+VIEW|TYPE)\b/i, "DROP"],
  [/\bTRUNCATE\b/i, "TRUNCATE"],
  [/\bDELETE\s+FROM\b/i, "DELETE"],
  [/\bUPDATE\s+["\w.]+\s+SET\b/i, "UPDATE (data rewrite)"],
  [/\bRENAME\s+(COLUMN|TO)\b/i, "RENAME"],
  [/\bALTER\s+COLUMN\s+["\w]+\s+(SET\s+DATA\s+)?TYPE\b/i, "ALTER COLUMN TYPE"],
  [/\bALTER\s+COLUMN\s+["\w]+\s+SET\s+NOT\s+NULL\b/i, "SET NOT NULL"],
];

type Migration = ReturnType<typeof readMigrationFiles>[number];
type JournalEntry = { idx: number; when: number; tag: string };
type Planned = { tag: string; hash: string; migration: Migration; destructive: string[] };

class RefusedError extends Error {}

function fail(message: string): never {
  throw new RefusedError(message);
}

function getDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    fail("DATABASE_URL is not set. It must come from the environment (no env-file fallback).");
  }
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    fail("DATABASE_URL is not a valid URL.");
  }
  if (!LOCAL_HOSTS.has(host) && process.env.IKYOMM_ALLOW_REMOTE_MIGRATE !== "1") {
    fail(
      `Refusing to migrate non-local database host "${host}". ` +
        "Production migrations run only through the deploy pipeline. " +
        "(Set IKYOMM_ALLOW_REMOTE_MIGRATE=1 only if you really mean it.)"
    );
  }
  return url;
}

function buildSslOptions(url: string): ConnectionOptions | undefined {
  const parsedUrl = new URL(url);
  const sslMode = parsedUrl.searchParams.get("sslmode");
  if (sslMode === "disable") {
    return undefined;
  }
  if (LOCAL_HOSTS.has(parsedUrl.hostname) && !sslMode) {
    return undefined;
  }
  return { minVersion: "TLSv1.2", rejectUnauthorized: sslMode === "verify-full" };
}

function getMigrationsFolder(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../drizzle");
}

function readJournal(folder: string): JournalEntry[] {
  const journal = JSON.parse(readFileSync(resolve(folder, "meta/_journal.json"), "utf8")) as {
    entries: JournalEntry[];
  };
  return journal.entries;
}

function findDestructive(sql: string[]): string[] {
  const found = new Set<string>();
  for (const statement of sql) {
    // ignore SQL comments so a comment mentioning DROP does not trigger the check
    const code = statement.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [pattern, label] of DESTRUCTIVE_PATTERNS) {
      if (pattern.test(code)) {
        found.add(label);
      }
    }
  }
  return [...found];
}

async function ensureMigrationsTable(client: Client): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${MIGRATIONS_SCHEMA}"`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);
}

async function getAppliedHashes(client: Client): Promise<Set<string>> {
  const result = await client.query<{ hash: string }>(
    `SELECT hash FROM "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}"`
  );
  return new Set(result.rows.map((row) => row.hash));
}

async function migrationsTableExists(client: Client): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>(
    "SELECT to_regclass($1) IS NOT NULL AS exists",
    [`"${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}"`]
  );
  return result.rows[0]?.exists ?? false;
}

function plan(applied: Set<string>): { pending: Planned[]; total: number } {
  const folder = getMigrationsFolder();
  const migrations = readMigrationFiles({ migrationsFolder: folder });
  const journal = readJournal(folder);
  if (journal.length !== migrations.length) {
    fail(`Journal has ${journal.length} entries but ${migrations.length} migrations were read.`);
  }
  const pending: Planned[] = [];
  migrations.forEach((migration, i) => {
    if (!applied.has(migration.hash)) {
      pending.push({
        tag: journal[i].tag,
        hash: migration.hash,
        migration,
        destructive: findDestructive(migration.sql),
      });
    }
  });
  return { pending, total: migrations.length };
}

async function withLock<T>(client: Client, fn: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const r = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY]);
    if (r.rows[0]?.ok) {
      break;
    }
    if (Date.now() > deadline) {
      const e = new Error("Another migration run holds the lock. Try again later.");
      (e as Error & { exitCode?: number }).exitCode = 3;
      throw e;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  try {
    return await fn();
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
  }
}

async function applyOne(client: Client, p: Planned): Promise<void> {
  await client.query("BEGIN");
  try {
    for (const statement of p.migration.sql) {
      const trimmed = statement.trim();
      if (trimmed) {
        await client.query(trimmed);
      }
    }
    await client.query(
      `INSERT INTO "${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}" ("hash", "created_at") VALUES ($1, $2)`,
      [p.hash, p.migration.folderMillis]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args.find((a) => !a.startsWith("--")) ?? "status";
  const json = args.includes("--json");
  if (command !== "status" && command !== "apply") {
    fail(`Unknown command "${command}". Use "status" or "apply".`);
  }

  const url = getDatabaseUrl();
  const client = new Client({ connectionString: url, ssl: buildSslOptions(url) });
  await client.connect();
  try {
    if (command === "status") {
      const applied = (await migrationsTableExists(client)) ? await getAppliedHashes(client) : new Set<string>();
      const { pending, total } = plan(applied);
      const destructive = pending.filter((p) => p.destructive.length > 0);
      if (json) {
        console.log(
          JSON.stringify({
            total,
            recorded: applied.size,
            pending: pending.map((p) => ({ tag: p.tag, destructive: p.destructive })),
            destructive: destructive.length > 0,
          })
        );
      } else {
        console.log(`Migrations in repo: ${total}. Recorded in database: ${applied.size}.`);
        if (pending.length === 0) {
          console.log("No pending migrations.");
        }
        for (const p of pending) {
          const flag = p.destructive.length ? `  <-- DESTRUCTIVE: ${p.destructive.join(", ")}` : "";
          console.log(`  pending: ${p.tag}${flag}`);
        }
      }
      return;
    }

    await withLock(client, async () => {
      await ensureMigrationsTable(client);
      const { pending } = plan(await getAppliedHashes(client));
      if (pending.length === 0) {
        console.log("No pending migrations.");
        return;
      }
      for (const p of pending) {
        console.log(`Applying ${p.tag} ...`);
        await applyOne(client, p);
        console.log(`  applied ${p.tag}`);
      }
      console.log(`Done: ${pending.length} migration(s) applied.`);
    });
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof RefusedError) {
    console.error(`REFUSED: ${error.message}`);
    process.exit(2);
  }
  const e = error as Error & { exitCode?: number; code?: string };
  console.error(`MIGRATION FAILED${e.code ? ` (postgres ${e.code})` : ""}: ${e.message}`);
  console.error("The failing migration was rolled back. Nothing after it was applied.");
  process.exit(e.exitCode ?? 1);
});
