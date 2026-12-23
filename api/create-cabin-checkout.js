const ORIGIN = 'https://konxion.us';

// Sales paused between events: set to false to reopen checkout
const SALES_PAUSED = true;

const CABIN_PRODUCTS = {
  luxury:  { name: 'KON.X.ION — Luxury Cabin',  description: 'Sleeps 2–4 · California King or 2 Double Beds · Hot tub · Room service · WiFi · Admission included', price: 41900 },
  premium: { name: 'KON.X.ION — Premium Cabin', description: 'Sleeps 4 · 2 Double Beds · Hot tub · Room service · WiFi · Admission included',                    price: 24900 },
};

const CABIN_MAX = { luxury: 4, premium: 5 };

const hits = new Map();
const WINDOW = 60_000;
const LIMIT  = 5;

function isRateLimited(ip) {
  const now  = Date.now();
  const entry = hits.get(ip) ?? { count: 0, start: now };
  if (now - entry.start > WINDOW) { hits.set(ip, { count: 1, start: now }); return false; }
  if (entry.count >= LIMIT) return true;
  entry.count++;
  hits.set(ip, entry);
  return false;
}

async function countSoldCabins(stripeKey, cabinType) {
  const res = await fetch('https://api.stripe.com/v1/checkout/sessions?payment_status=paid&limit=100', {
    headers: { 'Authorization': `Bearer ${stripeKey}` },
  });
  const data = await res.json();
  if (!Array.isArray(data.data)) return 0;
  return data.data.filter(s =>
    s.metadata?.product === 'cabin' && s.metadata?.cabin_type === cabinType
  ).length;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (SALES_PAUSED) return res.status(410).json({ error: 'Sales are closed. Next date coming soon.' });

  const ip = req.headers['x-forwarded-for']?.split(',')[0].trim() ?? 'unknown';
  if (isRateLimited(ip)) return res.status(429).json({ error: 'Too many requests' });

  const { name, email, cabinType } = req.body ?? {};

  if (!name || !email || !cabinType) return res.status(400).json({ error: 'Missing required fields' });

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Invalid email' });
  }

  const product = CABIN_PRODUCTS[cabinType];
  if (!product) return res.status(400).json({ error: 'Invalid cabin type' });

  const stripeKey = process.env.STRIPE_SECRET_KEY;

  try {
    const sold = await countSoldCabins(stripeKey, cabinType);
    const max  = CABIN_MAX[cabinType];
    if (sold >= max) {
      return res.status(409).json({ error: `This cabin type is sold out.` });
    }
  } catch (err) {
    console.error('Inventory check error:', err);
    return res.status(500).json({ error: 'Could not verify availability. Please try again.' });
  }

  const params = new URLSearchParams({
    'ui_mode': 'embedded_page',
    'mode': 'payment',
    'return_url': `${ORIGIN}/?payment=success&session_id={CHECKOUT_SESSION_ID}`,
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(product.price),
    'line_items[0][price_data][product_data][name]': product.name,
    'line_items[0][price_data][product_data][description]': product.description,
    'line_items[0][quantity]': '1',
    'customer_email': email,
    'metadata[attendee_name]': name,
    'metadata[attendee_email]': email,
    'metadata[cabin_type]': cabinType,
    'metadata[product]': 'cabin',
  });

  try {
    const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    const session = await stripeRes.json();
    if (!stripeRes.ok) {
      console.error('Stripe cabin error:', session.error);
      return res.status(500).json({ error: session.error?.message || 'Stripe error' });
    }

    return res.status(200).json({ clientSecret: session.client_secret });
  } catch (err) {
    console.error('Cabin checkout error:', err);
    return res.status(500).json({ error: 'Failed to create checkout session' });
  }
}
