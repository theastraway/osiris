/**
 * POST /api/billing/logout — clear the Osiris Pro (and admin) session cookies.
 * Signs the user out: Pro status drops back to Free on the next load.
 */
import { NextResponse } from 'next/server';
import { PRO_COOKIE, ADMIN_COOKIE } from '@/lib/billing';

export const dynamic = 'force-dynamic';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  const clear = { httpOnly: true, secure: true, sameSite: 'lax' as const, path: '/', maxAge: 0 };
  res.cookies.set(PRO_COOKIE, '', clear);
  res.cookies.set(ADMIN_COOKIE, '', clear);
  return res;
}
