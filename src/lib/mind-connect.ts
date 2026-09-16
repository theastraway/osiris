/**
 * Connect-your-MIND — the two-MIND bridge.
 *
 * Ozzie keeps its own MIND (the @ozzie tenant) for self-memory + the global
 * surveillance graph. Separately, a logged-in user can connect THEIR MIND via the
 * "Sign in with MIND" connect-app flow; we store their scoped key encrypted-at-rest
 * and, from then on, Ozzie reads context from + writes dossiers into the user's own
 * knowledge graph. Keyed by the Pro-session `sub`.
 */
import crypto from 'crypto';
import fs from 'fs/promises';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const PATH = `${DIR}/mind_connections.json`;
const SECRET = process.env.SESSION_SECRET || 'dev-insecure-secret-change-me';
const EXCHANGE_BASE = (process.env.MIND_CONNECT_BASE || 'https://mindapp.onrender.com').replace(/\/$/, '');
const CONSENT_URL = process.env.MIND_CONSENT_URL || 'https://m-i-n-d.ai/#/connect';

const aesKey = crypto.createHash('sha256').update('ozzie-mind-connect:' + SECRET).digest(); // 32 bytes
const b64u = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/* ── encryption at rest (AES-256-GCM) ── */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', aesKey, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
}
export function decryptSecret(blob: string): string {
  const [iv, tag, enc] = blob.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', aesKey, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

/* ── store (keyed by session sub) ── */
type Conn = { username: string; base: string; key_enc: string; connected_at: string };
async function readAll(): Promise<Record<string, Conn>> {
  try { return JSON.parse(await fs.readFile(PATH, 'utf8')); } catch { return {}; }
}
async function writeAll(m: Record<string, Conn>): Promise<void> {
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  await fs.writeFile(PATH, JSON.stringify(m));
}
export async function saveConnection(sub: string, c: { username: string; base: string; key: string }): Promise<void> {
  const all = await readAll();
  all[sub] = { username: c.username, base: c.base, key_enc: encryptSecret(c.key), connected_at: new Date().toISOString() };
  await writeAll(all);
}
export async function getConnectionMeta(sub: string): Promise<{ username: string; base: string } | null> {
  const c = (await readAll())[sub];
  return c ? { username: c.username, base: c.base } : null;
}
export async function removeConnection(sub: string): Promise<void> {
  const all = await readAll(); delete all[sub]; await writeAll(all);
}
async function userKey(sub: string): Promise<{ key: string; base: string } | null> {
  const c = (await readAll())[sub];
  if (!c) return null;
  try { return { key: decryptSecret(c.key_enc), base: c.base }; } catch { return null; }
}

/* ── signed state binds the consent round-trip to this user's session ── */
export function signState(sub: string): string {
  const body = b64u(JSON.stringify({ sub, exp: Date.now() + 600_000 }));
  const sig = crypto.createHmac('sha256', SECRET).update('state:' + body).digest('base64url');
  return `${body}.${sig}`;
}
export function verifyState(state: string): string | null {
  if (!state || !state.includes('.')) return null;
  const [body, sig] = state.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update('state:' + body).digest('base64url');
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try { const b = JSON.parse(Buffer.from(body, 'base64url').toString()); return b.exp < Date.now() ? null : b.sub; } catch { return null; }
}

export const consentUrl = () => CONSENT_URL;
export const exchangeBase = () => EXCHANGE_BASE;

/* ── dual-MIND I/O against the connected user's graph ── */
export async function writeToUserMind(sub: string, title: string, content: string, tags: string[]): Promise<boolean> {
  const conn = await userKey(sub);
  if (!conn) return false;
  try {
    const r = await fetch(`${conn.base}/documents`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': conn.key },
      body: JSON.stringify({ title, content, source: 'Ozzie', tags }), signal: AbortSignal.timeout(120000),
    });
    return r.ok;
  } catch { return false; }
}
export async function queryUserMind(sub: string, query: string): Promise<string> {
  const conn = await userKey(sub);
  if (!conn) return '';
  try {
    const r = await fetch(`${conn.base}/query`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': conn.key },
      body: JSON.stringify({ query, mode: 'hybrid' }), signal: AbortSignal.timeout(60000),
    });
    return ((await r.json()) as { response?: string }).response || '';
  } catch { return ''; }
}
