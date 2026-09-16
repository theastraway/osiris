/**
 * GET /api/ozzie/sentinel/feed — the live analyzed intelligence feed (Sentinel $5 / Pro).
 * All 50 channels in one searchable timeline with the full analyst read. Gated.
 */
import { NextRequest, NextResponse } from 'next/server';
import { hasSentinel, SENTINEL_COOKIE, PRO_COOKIE, PRICE_SENTINEL_USD } from '@/lib/billing';
import { readFeed } from '@/lib/sentinel';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const entitled = hasSentinel(req.cookies.get(SENTINEL_COOKIE)?.value, req.cookies.get(PRO_COOKIE)?.value);
  if (!entitled) {
    const recent = await readFeed(80);
    return NextResponse.json({ locked: true, price: PRICE_SENTINEL_USD, total: recent.length, teaser: recent.slice(0, 4).map((f) => ({ channel: f.channel, severity: f.severity, headline: f.headline, at: f.at })) });
  }
  return NextResponse.json({ locked: false, items: await readFeed(80) });
}
