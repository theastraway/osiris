/** POST /api/billing/checkout {email} → Stripe Checkout (subscription) URL for Osiris Pro. */
import { NextRequest, NextResponse } from 'next/server';
import { stripe, STRIPE_KEY, STRIPE_PRICE_PRO, PUBLIC_URL } from '@/lib/billing';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!STRIPE_KEY) return NextResponse.json({ error: 'Billing not configured' }, { status: 503 });
  const { email, plan } = await req.json().catch(() => ({ email: '', plan: '' }));
  const sentinel = plan === 'sentinel';
  const params: Record<string, string> = {
    'mode': 'subscription',
    'line_items[0][quantity]': '1',
    'success_url': `${PUBLIC_URL}/api/billing/confirm?session_id={CHECKOUT_SESSION_ID}${sentinel ? '&plan=sentinel' : ''}`,
    'cancel_url': `${PUBLIC_URL}/ozzie?checkout=cancelled`,
    'allow_promotion_codes': 'true',
  };
  if (sentinel) {
    // Inline $5/mo price — no pre-created Stripe price needed.
    params['line_items[0][price_data][currency]'] = 'usd';
    params['line_items[0][price_data][product_data][name]'] = 'Ozzie Sentinel — Live Intelligence Feed';
    params['line_items[0][price_data][unit_amount]'] = '500';
    params['line_items[0][price_data][recurring][interval]'] = 'month';
  } else {
    if (!STRIPE_PRICE_PRO) return NextResponse.json({ error: 'Billing not configured' }, { status: 503 });
    params['line_items[0][price]'] = STRIPE_PRICE_PRO;
  }
  if (email) params['customer_email'] = email;
  const session = await stripe('checkout/sessions', params);
  if (!session.url) return NextResponse.json({ error: 'Stripe error', detail: session }, { status: 502 });
  return NextResponse.json({ url: session.url });
}
