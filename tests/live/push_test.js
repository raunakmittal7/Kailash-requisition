// Push path: a phone row in push_subs -> page saves a message -> /api/push -> web-push delivers to the endpoint.
const https = require('https'), fs = require('fs'), crypto = require('crypto');
const { chromium } = require('playwright');
const { Pool } = require('pg');
const db = new Pool({ host: '/var/tmp/kgpg', port: 5433, user: 'postgres', database: 'kgt' });
const BASE = 'http://localhost:8787';
let got = [];
const fails = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails.push(m); };
(async () => {
  const srv = https.createServer({ key: fs.readFileSync(__dirname + '/rk.key'), cert: fs.readFileSync(__dirname + '/rk.crt') }, (q, r) => { let n = 0; q.on('data', d => n += d.length); q.on('end', () => { got.push({ path: q.url, n, enc: q.headers['content-encoding'] }); r.writeHead(201); r.end(); }); }).listen(8799);
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const sub = { endpoint: 'http://localhost:8799/ajay', keys: { p256dh: ecdh.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const ajay = (await db.query("select id from people where mobile='9000000006'")).rows[0].id;
  await db.query('insert into push_subs(endpoint, person, sub) values ($1,$2,$3)', [sub.endpoint, ajay, sub]);
  // Raw API checks
  const cfg = await fetch(BASE + '/api/push').then(r => r.json());
  ok(cfg.ready && cfg.key, 'push service says ready with a public key');
  const anon = await fetch(BASE + '/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ people: [ajay], body: 'x' }) });
  ok(anon.status === 401, 'not signed in cannot send pop-ups');
  const browser = await chromium.launch();
  const page = await (await browser.newContext()).newPage();
  await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, r => r.abort());
  page.on('pageerror', e => console.log('  PAGE ERROR', e.message));
  await page.goto(BASE);
  await page.fill('#lg_mob', '9000000001'); await page.fill('#lg_pw', 'pass123'); await page.click('#lg_go');
  await page.waitForSelector('header.top');
  const d = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
  await page.evaluate(d => { A.go('newreq'); draft.deadline = d; draft.items[0] = { ...draft.items[0], name: 'Cement', qty: 10, unit: 'bags', cat: 'Civil and structural', areaType: 'entire' }; A.submit(); }, d);
  await page.waitForTimeout(400);
  await page.evaluate(() => { const m = document.getElementById('modal'); if (!m.hidden) { const b = [...m.querySelectorAll('button')].find(b => /send anyway|yes/i.test(b.textContent)); b && b.click(); } });
  await page.evaluate(() => Live.flush());
  for (let i = 0; i < 30 && !got.length; i++) await page.waitForTimeout(200);
  ok(got.length >= 1 && got[0].path === '/ajay' && got[0].enc === 'aes128gcm' && got[0].n > 50, 'Ajay\'s phone got an encrypted pop-up when the storekeeper sent a requisition (' + JSON.stringify(got[0] || null) + ')');
  // My account shows the switch
  await page.evaluate(() => A.account()); await page.waitForTimeout(500);
  const txt = await page.evaluate(() => document.getElementById('ac_push').textContent);
  ok(/Pop-ups are (off|on|blocked)|cannot show|not switched/.test(txt), 'My account shows the pop-up switch: ' + txt);
  // People can only see their own phone rows
  const seen = await page.evaluate(async () => (await SB.from('push_subs').select('endpoint')).data);
  ok(Array.isArray(seen) && seen.length === 0, 'storekeeper cannot see other people\'s phones');
  await browser.close(); srv.close(); await db.end();
  console.log(fails.length ? 'FAILED ' + fails.length : 'ALL PASSED');
})().catch(e => { console.error(e); process.exit(1); });
