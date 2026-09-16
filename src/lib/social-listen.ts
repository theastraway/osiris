/**
 * Social listening — find tweets that tag Ozzie/Astra and dedup them.
 * Reads recent @mentions of OZZIE_X_HANDLE via the Apify Tweet Scraper (no X API
 * needed) and tracks which we've already handled so we never reply twice.
 * Posting the replies lives in /api/ozzie/cron/mentions (owl drafts → Blotato posts).
 */
import fs from 'fs/promises';

const DIR = process.env.OSIRIS_DATA_DIR || '/data';
const SEEN_PATH = `${DIR}/mentions_seen.json`;
const APIFY = process.env.APIFY_API_KEY || '';
const HANDLE = (process.env.OZZIE_X_HANDLE || '').replace(/^@/, '').trim();

export type Mention = { id: string; url: string; text: string; author: string };

async function seenIds(): Promise<string[]> {
  try { return JSON.parse(await fs.readFile(SEEN_PATH, 'utf8')); } catch { return []; }
}
export async function markSeen(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const s = new Set([...(await seenIds()), ...ids]);
  try { await fs.mkdir(DIR, { recursive: true }); } catch { /* exists */ }
  // keep the last 500 ids — plenty to dedup a 15-min polling window
  await fs.writeFile(SEEN_PATH, JSON.stringify([...s].slice(-500)));
}

export const listenerConfigured = () => Boolean(APIFY && HANDLE);
export const watchedHandle = () => HANDLE;

/** Pull the latest tweets that tag the watched handle (excluding our own posts). */
export async function fetchMentions(max = 15): Promise<Mention[]> {
  if (!APIFY || !HANDLE) return [];
  const input = { searchTerms: [`@${HANDLE} -from:${HANDLE}`], sort: 'Latest', maxItems: max, tweetLanguage: 'en' };
  const r = await fetch(`https://api.apify.com/v2/acts/apidojo~tweet-scraper/run-sync-get-dataset-items?token=${APIFY}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) return [];
  const items = await r.json().catch(() => []);
  return (Array.isArray(items) ? items : [])
    .map((t: Record<string, unknown>): Mention => ({
      id: String(t.id || t.tweetId || ''),
      url: String(t.url || t.twitterUrl || ''),
      text: String(t.text || t.fullText || ''),
      author: String((t.author as Record<string, unknown> | undefined)?.userName || t.username || ''),
    }))
    .filter((m) => m.id && m.text);
}

/** Only the mentions we have not already handled. */
export async function newMentions(max = 15): Promise<Mention[]> {
  const all = await fetchMentions(max);
  const s = new Set(await seenIds());
  return all.filter((m) => !s.has(m.id));
}
