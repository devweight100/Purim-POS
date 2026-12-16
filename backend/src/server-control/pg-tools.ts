import { spawn } from 'child_process';
import * as fs from 'fs';

/**
 * Runs PostgreSQL client tools (pg_dump / pg_restore / psql) for backup and restore.
 * - Shop server: inside the database container (`docker exec -i pos-purim-db ...`), as the existing backup does.
 * - PG_TOOLS=local (tests / a machine without Docker): the local binaries, connecting with DATABASE_URL.
 */
export interface PgTarget {
  container: string;
  user: string;
  password: string;
  host: string;
  port: string;
  db: string;
}

export function pgTarget(): PgTarget {
  const t: PgTarget = {
    container: process.env.POSTGRES_CONTAINER || 'pos-purim-db',
    user: 'pos_admin',
    password: '',
    host: '127.0.0.1',
    port: '5432',
    db: 'pos_purim',
  };
  try {
    const url = new URL(process.env.DATABASE_URL || '');
    if (url.username) t.user = decodeURIComponent(url.username);
    if (url.password) t.password = decodeURIComponent(url.password);
    if (url.hostname) t.host = url.hostname;
    if (url.port) t.port = url.port;
    if (url.pathname.length > 1) t.db = decodeURIComponent(url.pathname.slice(1));
  } catch {
    /* defaults */
  }
  return t;
}

export function pgLocalMode(): boolean {
  return (process.env.PG_TOOLS || '').toLowerCase() === 'local';
}

export interface PgRunOptions {
  /** File streamed to the tool's stdin. */
  stdinFile?: string;
  /** File that receives the tool's stdout. */
  stdoutFile?: string;
  timeoutMs?: number;
}

export interface PgRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Run `tool args...` against the shop database server (the tool's own -d picks the database). */
export function runPg(tool: 'pg_dump' | 'pg_restore' | 'psql', args: string[], opts: PgRunOptions = {}): Promise<PgRunResult> {
  const t = pgTarget();
  const local = pgLocalMode();
  const conn = local ? ['-h', t.host, '-p', t.port, '-U', t.user] : ['-U', t.user];
  const cmd = local ? tool : 'docker';
  const fullArgs = local ? [...conn, ...args] : ['exec', '-i', t.container, tool, ...conn, ...args];
  const env = local ? { ...process.env, PGPASSWORD: t.password } : process.env;
  return new Promise((resolve) => {
    const child = spawn(cmd, fullArgs, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let out: fs.WriteStream | null = null;
    let outDone: Promise<void> = Promise.resolve();
    if (opts.stdoutFile) {
      out = fs.createWriteStream(opts.stdoutFile);
      const ws = out;
      outDone = new Promise((r) => ws.on('close', () => r()));
      child.stdout.pipe(ws);
    } else {
      child.stdout.on('data', (d) => {
        if (stdout.length < 1_000_000) stdout += d.toString();
      });
    }
    child.stderr.on('data', (d) => {
      if (stderr.length < 200_000) stderr += d.toString();
    });
    const timer = opts.timeoutMs ? setTimeout(() => child.kill(), opts.timeoutMs) : null;
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      out?.end();
      resolve({ code: -1, stdout, stderr: stderr + e.message });
    });
    child.on('close', async (code) => {
      if (timer) clearTimeout(timer);
      await outDone;
      resolve({ code, stdout, stderr });
    });
    child.stdin.on('error', () => undefined);
    if (opts.stdinFile) fs.createReadStream(opts.stdinFile).pipe(child.stdin);
    else child.stdin.end();
  });
}

/** psql -c ... against the maintenance database ("postgres"); each command runs on its own (no transaction). */
export async function psqlAdmin(commands: string[], db = 'postgres'): Promise<PgRunResult> {
  const args = ['-d', db, '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-tA'];
  for (const c of commands) args.push('-c', c);
  return runPg('psql', args, { timeoutMs: 120_000 });
}

/** Quote a database name for SQL. */
export function ident(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

/** Quote a string literal for SQL. */
export function literal(value: string): string {
  return "'" + value.replace(/'/g, "''") + "'";
}
