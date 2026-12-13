/**
 * Broadcast Ozzie's intelligence into the community Discord via channel webhooks.
 * Webhooks (not the bot token) keep this credential-light: each channel has its own
 * URL in env. No-ops if a webhook isn't configured, so it's safe to leave unset.
 *   ozzie_intel → #ozzie-intel  ·  signals → #signals  ·  daily_brief → #daily-brief
 */
import type { ProvSource } from './ingest-core';
import { gatePublicPost } from './provenance-cite';

type Channel = 'ozzie_intel' | 'signals' | 'daily_brief';

const HOOKS: Record<Channel, string | undefined> = {
  ozzie_intel: process.env.DISCORD_WEBHOOK_OZZIE_INTEL,
  signals: process.env.DISCORD_WEBHOOK_SIGNALS || process.env.DISCORD_WEBHOOK_OZZIE_INTEL,
  daily_brief: process.env.DISCORD_WEBHOOK_DAILY_BRIEF,
};

/** Split content on paragraph/line boundaries into Discord-sized (<2000 char) chunks. */
function chunk(text: string, max = 1900): string[] {
  const out: string[] = [];
  let buf = '';
  for (const line of text.split('\n')) {
    const piece = line.length > max ? line.slice(0, max) : line;
    if ((buf + '\n' + piece).length > max) { if (buf) out.push(buf); buf = piece; }
    else { buf = buf ? buf + '\n' + piece : piece; }
  }
  if (buf) out.push(buf);
  return out.slice(0, 5); // never flood a channel
}

/**
 * Post to a public channel. Every caller goes through the grounding gate (provenance-cite.ts
 * gatePublicPost): with no Tier-1/2 source the post is held and nothing reaches Discord.
 * Callers keep their private email path, which is not gated.
 */
export async function broadcastDiscord(channel: Channel, content: string, opts: { sources?: ProvSource[]; inline?: boolean } = {}): Promise<boolean> {
  const url = HOOKS[channel];
  if (!url || !content.trim()) return false;
  // inline: each line already carries its own item's link (source-items.ts groundText), so no extra block.
  const gate = gatePublicPost(content, opts.sources, process.env, !opts.inline);
  if (!gate.post) { console.log(`[discord] ${channel} ${gate.reason} (${content.slice(0, 80).replace(/\s+/g, ' ')})`); return false; }
  console.log(`[discord] ${channel} posted with ${gate.sources.length} source(s)`);
  try {
    for (const part of chunk(gate.content)) {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: part, allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(20000),
      });
    }
    return true;
  } catch { return false; }
}
