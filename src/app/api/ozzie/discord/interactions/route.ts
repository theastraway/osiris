/**
 * POST /api/ozzie/discord/interactions  — Discord Interactions endpoint (slash command /ozzie)
 *
 * This is how Ozzie lives in the MIND Discord server. A user runs `/ozzie <query>` in a
 * channel; Discord posts the interaction here. We verify Discord's Ed25519 signature with
 * the app PUBLIC key (no bot token needed at runtime), acknowledge instantly with a
 * "thinking…" defer, then — via after() — call the same Ozzie service brain the Telegram
 * and n8n channels use and edit the reply in.
 *
 * Env: DISCORD_PUBLIC_KEY (public), DISCORD_APP_ID (public), OZZIE_N8N_TOKEN (service auth).
 */
import { NextRequest, NextResponse, after } from 'next/server';
import crypto from 'crypto';

export const dynamic = 'force-dynamic';
export const maxDuration = 240;

const PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY || '';
const APP_ID = process.env.DISCORD_APP_ID || '';
const SELF = process.env.OSIRIS_SELF_BASE || 'http://localhost:3000';
const SERVICE = process.env.OZZIE_N8N_TOKEN || process.env.CRON_SECRET || '';

// SPKI DER prefix for a raw 32-byte Ed25519 public key — lets Node verify without extra deps.
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function verifySignature(sigHex: string, timestamp: string, rawBody: string): boolean {
  try {
    if (!PUBLIC_KEY || !sigHex || !timestamp) return false;
    const pub = crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(PUBLIC_KEY, 'hex')]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(timestamp + rawBody), pub, Buffer.from(sigHex, 'hex'));
  } catch { return false; }
}

async function askOzzie(text: string): Promise<string> {
  try {
    const r = await fetch(`${SELF}/api/ozzie/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ozzie-service': SERVICE },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(220000),
    });
    const d = await r.json().catch(() => ({}));
    return (d.reply as string) || 'Sorry — I hit an error on that one.';
  } catch (e) { return `Ozzie error: ${(e as Error).message}`; }
}

/** Edit the deferred reply with Ozzie's answer (interaction token authorizes — no bot token). */
async function followup(interactionToken: string, content: string): Promise<void> {
  try {
    await fetch(`https://discord.com/api/v10/webhooks/${APP_ID}/${interactionToken}/messages/@original`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: content.slice(0, 1900) }),
      signal: AbortSignal.timeout(30000),
    });
  } catch { /* best effort */ }
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const sig = req.headers.get('x-signature-ed25519') || '';
  const ts = req.headers.get('x-signature-timestamp') || '';
  if (!verifySignature(sig, ts, raw)) return new NextResponse('invalid request signature', { status: 401 });

  const body = JSON.parse(raw || '{}');

  // 1 = PING (Discord verifying the endpoint) → PONG
  if (body.type === 1) return NextResponse.json({ type: 1 });

  // 2 = APPLICATION_COMMAND
  if (body.type === 2) {
    const name: string = body.data?.name || '';
    const query: string = (body.data?.options?.find((o: { name: string; value: string }) => o.name === 'query')?.value) || 'help';
    const token: string = body.token;

    if (name === 'ozzie') {
      // Defer immediately (must answer within 3s); Ozzie's real work runs after the response.
      after(async () => { await followup(token, await askOzzie(query)); });
      return NextResponse.json({ type: 5 }); // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE
    }
  }

  return NextResponse.json({ type: 4, data: { content: 'Unknown command.' } });
}
