/**
 * GET    /api/ozzie/mind/status  → { connected, username }
 * DELETE /api/ozzie/mind/status  → disconnect (forget the user's MIND key)
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifySession, PRO_COOKIE } from '@/lib/billing';
import { getConnectionMeta, removeConnection } from '@/lib/mind-connect';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const s = verifySession(req.cookies.get(PRO_COOKIE)?.value);
  if (!s) return NextResponse.json({ connected: false });
  const c = await getConnectionMeta(s.sub);
  return NextResponse.json({ connected: !!c, username: c?.username || null });
}

export async function DELETE(req: NextRequest) {
  const s = verifySession(req.cookies.get(PRO_COOKIE)?.value);
  if (s) await removeConnection(s.sub);
  return NextResponse.json({ ok: true });
}
