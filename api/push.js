// Sends phone pop-up notifications (web push) for the website's alerts.
// The page calls this right after it queues a message (new task, reminder, urgent, ...).
// The private push key lives only on the server, as the Vercel environment variable VAPID_PRIVATE_KEY.
//
// GET  /api/push  -> {ready:true|false, key:"<public key>"}
// POST /api/push  -> {sent:n}   body: {people:["<person uuid>"], title:"...", body:"...", url:"/..."}

const webpush = require('web-push');

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://sptzqdmxrctnlloxjgeq.supabase.co';
const SUPABASE_KEY = 'sb_publishable_3giQunKA0R5rokf5bPtE_A_BFbh670V'; // public by design
// Public half of the push key pair (safe to publish). The private half is VAPID_PRIVATE_KEY.
const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || 'BF4PXcVXj1gnjljDs8LNqAfbJJcJ35kR6mL_6L84arzar8BokepYPLEE6SQ2tarEWbR2ITVOVMUD4G4VE_OsEF4';
const SUBJECT = process.env.VAPID_SUBJECT || 'https://kailashrequisition.vercel.app';

const send = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};
const clip = (s, n) => String(s || '').slice(0, n);

module.exports = async (req, res) => {
  const ready = !!process.env.VAPID_PRIVATE_KEY;
  if (req.method === 'GET') return send(res, 200, { ready, key: ready ? PUBLIC_KEY : null });
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  if (!ready) return send(res, 503, { error: 'not_configured' });

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return send(res, 401, { error: 'not_granted' });
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const people = (Array.isArray(body?.people) ? body.people : []).filter(x => /^[0-9a-f-]{36}$/.test(String(x))).slice(0, 50);
  if (!people.length) return send(res, 200, { sent: 0 });

  // Ask the database, as the signed-in caller, for those people's phones. Not signed in: nothing comes back.
  let subs = [];
  try {
    const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/push_targets', {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_people: people }),
    });
    if (r.status === 401 || r.status === 403) return send(res, 401, { error: 'not_granted' });
    if (!r.ok) return send(res, 502, { error: 'failed' });
    subs = await r.json();
  } catch { return send(res, 502, { error: 'failed' }); }

  webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const payload = JSON.stringify({ title: clip(body.title, 80) || 'Kailasha Requisitions', body: clip(body.body, 300), url: clip(body.url, 200) || '/' });
  let sent = 0;
  await Promise.all((subs || []).map(async s => {
    const sub = typeof s === 'string' ? JSON.parse(s) : s;
    try { await webpush.sendNotification(sub, payload, { TTL: 60 * 60 * 24 }); sent++; } catch (e) { if (process.env.PUSH_DEBUG) console.error("push failed", e.statusCode || "", e.message); }
  }));
  return send(res, 200, { sent });
};
