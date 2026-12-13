/**
 * POST /api/ozzie/cron/monitor-scan  (header X-Cron-Secret)
 * Evaluates every Ozzie monitor against live feeds; on a fresh trigger (respecting
 * each monitor's cooldown) it emails the alert and posts it to Discord.
 */
import { NextRequest, NextResponse, after } from 'next/server';
import { listMonitors, saveMonitors, evaluate } from '@/lib/monitors';
import { sendEmail, alertDestination } from '@/lib/notify';
import { broadcastDiscord } from '@/lib/discord-broadcast';
import { logRun } from '@/lib/runlog';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get('x-cron-secret') !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  const ALERT_EMAIL = await alertDestination();   // configurable destination (chat/settings)
  const monitors = await listMonitors();
  const now = Date.now();
  const fired: Array<{ label: string; message: string }> = [];

  for (const m of monitors) {
    try {
      const res = await evaluate(m);
      m.state = res.state;                                   // always persist state (dedup/baseline)
      const cooled = now - (m.lastAlert || 0) >= m.cooldownMin * 60_000;
      if (res.triggered && res.message && cooled) {
        m.lastAlert = now;
        fired.push({ label: m.label, message: res.message });
        const subject = `🛰️ Ozzie Alert — ${m.label}`;
        const html = `<div style="font-family:system-ui,sans-serif;max-width:620px"><h3>${subject}</h3><pre style="white-space:pre-wrap;font-family:inherit;line-height:1.6">${res.message.replace(/</g, '&lt;')}</pre><hr/><small>Osiris · osiris.theastraway.com/ozzie</small></div>`;
        if (ALERT_EMAIL) await sendEmail(ALERT_EMAIL, subject, html, res.message);
        // Public Discord needs the alert's own primary records (USGS event pages, the NASA FIRMS
        // dataset). With none it is held by the grounding gate; the owner's email still goes (to-do 045e3f51).
        const msg = res.message, src = res.sources || [];
        const inline = src.length > 0 && src.every((s) => msg.includes(s.source_url));   // quake lines already carry their USGS link
        after(() => broadcastDiscord('ozzie_intel', `# ${subject}\n\n${msg}`, { sources: src, inline }));
        // Monitor alerts belong to whoever set the monitor; they never go into the
        // public @ozzie MIND (uncited, and private to the monitor owner; to-do a11fbeb7).
      }
    } catch { /* skip this monitor this cycle */ }
  }

  await saveMonitors(monitors);
  await logRun('monitors', true, `evaluated ${monitors.length} · fired ${fired.length}${fired.length ? ': ' + fired.map((f) => f.label).join(', ') : ''}`);
  return NextResponse.json({ ok: true, evaluated: monitors.length, fired: fired.length, alerts: fired.map((f) => f.label) });
}
