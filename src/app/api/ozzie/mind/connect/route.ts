/**
 * GET /api/ozzie/mind/connect — start "Connect your MIND".
 * Requires a Pro session, then redirects the browser to the MIND consent page with
 * a signed state bound to this user. After consent, MIND redirects to /callback.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifySession, PRO_COOKIE, PUBLIC_URL } from '@/lib/billing';
import { signState, consentUrl } from '@/lib/mind-connect';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const s = verifySession(req.cookies.get(PRO_COOKIE)?.value);
  if (!s) return NextResponse.redirect(`${PUBLIC_URL}/ozzie?mind=login_required`);
  const redirectUri = `${PUBLIC_URL}/api/ozzie/mind/callback`;
  const url = `${consentUrl()}?app=ozzie&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(signState(s.sub))}`;
  return NextResponse.redirect(url);
}
