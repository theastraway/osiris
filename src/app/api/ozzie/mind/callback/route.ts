/**
 * GET /api/ozzie/mind/callback?mind_code=&state= — finish "Connect your MIND".
 * Verifies the signed state, exchanges the one-time code for the user's scoped MIND
 * key (server-to-server), stores it encrypted, and returns to the console.
 */
import { NextRequest, NextResponse } from 'next/server';
import { PUBLIC_URL } from '@/lib/billing';
import { verifyState, saveConnection, exchangeBase } from '@/lib/mind-connect';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('mind_code') || '';
  const sub = verifyState(req.nextUrl.searchParams.get('state') || '');
  if (!sub || !code) return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=error`);
  try {
    const r = await fetch(`${exchangeBase()}/developer/connect-app/exchange`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }), signal: AbortSignal.timeout(30000),
    });
    if (!r.ok) return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=exchange_failed`);
    const d = await r.json(); // { key, username, base }
    if (!d.key || !d.base) return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=exchange_failed`);
    await saveConnection(sub, { username: d.username || 'you', base: d.base, key: d.key });
    return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=connected`);
  } catch { return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=error`); }
}
