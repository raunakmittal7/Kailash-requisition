// Test of the combined project view (2026-12-03): category boxes, one vendor sheet and one quote
// for all requisitions of a project waiting for quotes, and Edit items for Raunak and the procurement manager.
// Run on a freshly reset database (reset.sh, then 002 and 003), with the mock server started.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const BASE = 'http://localhost:8787';
const db = new Pool({ host: '/var/tmp/kgpg', port: 5433, user: 'postgres', database: 'kgt' });
const q = async (s, a) => (await db.query(s, a)).rows;
let browser, fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
async function login(mobile) {
  const page = await (await browser.newContext()).newPage();
  await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, r => r.abort());
  page.on('pageerror', e => { console.log('  PAGE ERROR', mobile, e.message); fails++; });
  await page.goto(BASE);
  await page.fill('#lg_mob', mobile); await page.fill('#lg_pw', 'pass123'); await page.click('#lg_go');
  await page.waitForSelector('header.top', { timeout: 8000 });
  return page;
}
const settle = p => p.evaluate(() => Live.flush());
const modalText = p => p.evaluate(() => document.getElementById('modal').hidden ? '' : document.getElementById('modal').innerText);
const appText = p => p.evaluate(() => document.getElementById('app').innerText);
const reqId = async no => (await q('select id from requisitions where number=$1', [no]))[0]?.id;
async function raise(p, deadline, items) {
  await p.evaluate(([deadline, items]) => {
    A.go('newreq'); draft.deadline = deadline;
    items.forEach(([name, qty, unit, cat, brand], i) => { if (i) A.dAdd(); draft.items[i] = { ...draft.items[i], name, qty, unit, cat, brand: brand || '', areaType: 'entire', fromList: true }; });
    A.submit();
  }, [deadline, items]);
  if (/Already asked for/.test(await modalText(p))) await p.evaluate(() => { const b = [...document.querySelectorAll('#modal button')].find(x => /Send anyway|send/i.test(x.textContent) && !/Cancel/.test(x.textContent)); b && b.click(); });
  await settle(p); await wait(200);
}

(async () => {
  browser = await chromium.launch();
  await q("insert into vendors(name, mobile) values ('Shree Traders', '9800000001')");
  const Y = new Date().getFullYear(), no = n => `KG/JAI/${Y}/00${n}`;

  const sj = await login('9000000001');
  await raise(sj, day(3), [['OPC 53 grade cement', 400, 'bags', 'Civil and structural', 'UltraTech'], ['River sand', 6, 'brass', 'Civil and structural'], ['Copper wire 1.5 sq mm', 10, 'coils', 'Electrical', 'Havells']]);
  await raise(sj, day(2), [['OPC 53 grade cement', 150, 'bags', 'Civil and structural', 'UltraTech'], ['Stone chips 20 mm', 8, 'brass', 'Civil and structural']]);
  await raise(sj, day(6), [['Wall putty', 40, 'bags', 'Paint and finishing']]);
  const r1 = await reqId(no(1)), r2 = await reqId(no(2)), r3 = await reqId(no(3));
  ok(r1 && r2 && r3, 'three Jaigaon requisitions sent');
  ok(!/Combined by project/.test(await sj.evaluate(() => { A.go('reqs'); return document.getElementById('app').innerText; })), 'storekeeper does not get the combined view');

  const ajay = await login('9000000006');
  await ajay.evaluate(([a, b]) => { A.approve(a); A.approve(b); }, [r1, r2]); await settle(ajay);
  ok((await q('select count(*)::int n from requisitions where stage=$1', ['quotes']))[0].n === 2, 'Ajay approved two; one still waiting for Ajay');

  // ---------- PM: combined view ----------
  const pm = await login('9000000005');
  await pm.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  const pv = await appText(pm);
  ok(/Civil and structural/.test(pv) && /Electrical/.test(pv) && /Paint and finishing/.test(pv), 'combined view has one box per category');
  ok(pv.includes(no(1)) && pv.includes(no(2)) && pv.includes(no(3)), 'all open Jaigaon requisitions shown');
  ok((pv.match(/OPC 53 grade cement/g) || []).length === 2, 'cement stays on two lines in the view (not merged item-wise)');
  const btns = await pm.evaluate(() => [...document.querySelectorAll('.pcat')].map(b => ({ c: b.querySelector('h3 span').textContent, sheet: /Vendor sheet/.test(b.innerText), quote: /Add quote/.test(b.innerText) })));
  ok(btns.find(b => b.c === 'Civil and structural').sheet && btns.find(b => b.c === 'Civil and structural').quote, 'Civil box has Vendor sheet and Add quote');
  ok(!btns.find(b => b.c === 'Paint and finishing').sheet, 'no vendor sheet for a category whose requisition is not yet approved');

  await pm.evaluate(() => A.projSheet('JAI', 'Civil and structural'));
  const sheet = await modalText(pm);
  ok(/550 bags/.test(sheet) && /150 \(002\) \+ 400 \(001\)/.test(sheet), 'vendor sheet: cement merged to 550 bags, with the split shown');
  ok(/River sand/.test(sheet) && /Stone chips/.test(sheet), 'vendor sheet has the other Civil items');
  const vid = (await q("select id from vendors where name='Shree Traders'"))[0].id;
  await pm.evaluate(v => { A.svToggle(v); A.sendSheet(tmp.pr.id, 0); }, vid); await settle(pm);
  const act = await q("select ref, what as text from activity where what like 'Sent Civil and structural sheet%'");
  ok(act.length === 2 && act.every(a => /combined sheet/.test(a.text)), 'sending is logged on both requisitions: ' + act.map(a => a.ref).join(', '));

  // ---------- PM: one quote for the combined sheet ----------
  await pm.evaluate(() => A.projQuote('JAI', 'Civil and structural'));
  ok(/Enter one rate per line/.test(await modalText(pm)), 'combined quote form opens');
  await pm.evaluate(v => { document.getElementById('q_v').value = v; document.getElementById('q_b').value = 'UltraTech';
    tmp.pr.items.forEach(it => { document.getElementById('q_' + it.id).value = { 'OPC 53 grade cement': 395, 'River sand': 4800, 'Stone chips 20 mm': 3900 }[it.name]; });
    A.saveQuote(tmp.pr.id, 0); }, vid);
  await settle(pm); await wait(200);
  const ql = await q(`select r.number, l.name, ql.rate from quote_lines ql join quotes qu on qu.id=ql.quote join requisitions r on r.id=qu.req join req_lines l on l.id=ql.line order by r.number, l.name`);
  ok(ql.length === 4, 'quote saved as 4 lines across the two requisitions: ' + ql.length);
  ok(ql.filter(x => x.name === 'OPC 53 grade cement').every(x => +x.rate === 395) && ql.filter(x => x.name === 'OPC 53 grade cement').length === 2, 'cement rate applied to each requisition');
  ok((await q('select count(*)::int n from quotes'))[0].n === 2, 'one quote per requisition');

  // ---------- PM sends the quoted category to Raunak from the combined view ----------
  await pm.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  ok(/Send to Raunak \(2\)/.test(await appText(pm)), 'Civil box offers Send to Raunak for 2 requisitions');
  const rkb = await login('9000000008');
  await rkb.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  ok(/Send to Raunak \(2\)/.test(await appText(rkb)), 'Raunak also gets Send to Raunak');
  await pm.evaluate(() => A.projSend('JAI', 'Civil and structural')); await settle(pm);
  const sx = await q('select number, stage, extra from requisitions where id in ($1,$2) order by number', [r1, r2]);
  ok(sx[0].stage === 'quotes' && sx[0].extra.catState['Civil and structural'] === 'final', '001 (also has Electrical): Civil sent to Raunak, Electrical stays');
  ok(sx[1].stage === 'final', '002 (Civil only): goes to Raunak as usual');
  const rk0 = await login('9000000008');
  ok(await rk0.evaluate(([a, b]) => { const p = pendingFor(me()).map(x => x.r?.id); return p.includes(a) && p.includes(b); }, [r1, r2]), 'both on Raunak\'s dashboard');

  // ---------- PM edits items: name, category, quantity ----------
  await pm.evaluate(id => A.projEdit(id), r1);
  ok(await pm.evaluate(() => !!document.querySelector('#projed input[aria-label^="Name of item"]')), 'PM gets name and category boxes');
  await pm.evaluate(() => { const it = tmp.edit.items.find(i => i.name === 'Copper wire 1.5 sq mm'); it.name = 'Copper wire 2.5 sq mm'; it.qty = 12; A.edSave(); });
  await settle(pm);
  const cw = await q('select name, qty from req_lines where req=$1 and name like $2', [r1, 'Copper wire%']);
  ok(cw.length === 1 && cw[0].name === 'Copper wire 2.5 sq mm' && +cw[0].qty === 12, 'PM renamed and changed quantity');
  await pm.evaluate(id => { A.projEdit(id); const it = tmp.edit.items.find(i => i.name === 'River sand'); it.cat = 'Electrical'; A.edSave(); }, r1);
  ok(/already has quoted rates/.test(await pm.evaluate(() => document.getElementById('ed_err')?.textContent || '')), 'category change blocked once rates are quoted');
  await pm.evaluate(() => { tmp.edit = null; render(); });
  ok((await q("select count(*)::int n from activity where what like 'Changed Copper wire 1.5 sq mm%'"))[0].n >= 1, 'edit in the activity log');

  // ---------- Raunak: Edit items in the combined view; category change ----------
  const rk = await login('9000000008');
  await rk.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  ok(await rk.evaluate(() => document.querySelectorAll('.pcat button.edit').length >= 3), 'Raunak sees Edit items');
  await rk.evaluate(id => { A.projEdit(id); const it = tmp.edit.items[0]; it.cat = 'Civil and structural'; it.qty = 45; A.edSave(); }, r3);
  await settle(rk);
  const wp = (await q('select qty, extra from req_lines where req=$1', [r3]))[0];
  ok(+wp.qty === 45 && wp.extra.cat === 'Civil and structural', 'Raunak changed quantity and category: ' + JSON.stringify({ q: wp.qty, c: wp.extra.cat }));

  // ---------- Ravi: Kaveri Agro only ----------
  const rv = await login('9000000007');
  await rv.evaluate(() => { A.go('reqs'); A.reqMode('proj'); });
  ok(!/Jaigaon/.test(await appText(rv)), 'Ravi sees no Jaigaon in the combined view');
  ok(await rv.evaluate(() => !document.querySelector('.pcat button.edit')), 'Ravi gets no Edit items in the combined view');

  await browser.close(); await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
