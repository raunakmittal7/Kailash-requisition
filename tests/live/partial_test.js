// Test (2026-12-03): a quoted category moves on to Raunak and to its PO while the other categories wait for quotes.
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
  page.on('console', m => { if (m.type() === 'error' && /42501|not allowed|cannot move/i.test(m.text())) { console.log('  DB ERROR', mobile, m.text()); fails++; } });
  await page.goto(BASE);
  await page.fill('#lg_mob', mobile); await page.fill('#lg_pw', 'pass123'); await page.click('#lg_go');
  await page.waitForSelector('header.top', { timeout: 8000 });
  return page;
}
const settle = async p => { await p.evaluate(() => Live.flush()); await wait(150); };
const fresh = async p => { await p.reload(); await p.waitForSelector('header.top'); };
const stage = async id => (await q('select stage, extra from requisitions where id=$1', [id]))[0];
async function quote(p, rid, cat, vid, rates) {
  await p.evaluate(([rid, cat, vid, rates]) => { const r = R(rid), k = catsOf(r).indexOf(cat); A.addQuote(rid, k);
    document.getElementById('q_v').value = vid; document.getElementById('q_b').value = 'Any';
    r.items.filter(i => i.cat === cat).forEach(it => { document.getElementById('q_' + it.id).value = rates[it.name]; });
    A.saveQuote(rid, k); }, [rid, cat, vid, rates]);
  await settle(p);
}

(async () => {
  browser = await chromium.launch();
  await q("insert into vendors(name, mobile) values ('Shree Traders', '9800000001'), ('Bijli Ghar', '9800000002')");
  const v1 = (await q("select id from vendors where name='Shree Traders'"))[0].id, v2 = (await q("select id from vendors where name='Bijli Ghar'"))[0].id;
  const sj = await login('9000000001');
  await sj.evaluate(d => { A.go('newreq'); draft.deadline = d;
    draft.items[0] = { ...draft.items[0], name: 'OPC 53 grade cement', qty: 400, unit: 'bags', cat: 'Civil and structural', areaType: 'entire', fromList: true };
    A.dAdd(); draft.items[1] = { ...draft.items[1], name: 'River sand', qty: 6, unit: 'brass', cat: 'Civil and structural', areaType: 'entire', fromList: true };
    A.dAdd(); draft.items[2] = { ...draft.items[2], name: 'Copper wire 1.5 sq mm', qty: 10, unit: 'coils', cat: 'Electrical', areaType: 'entire', fromList: true };
    A.submit(); }, day(3));
  await settle(sj);
  const rid = (await q('select id from requisitions'))[0].id;
  const ajay = await login('9000000006');
  await ajay.evaluate(id => A.approve(id), rid); await settle(ajay);
  ok((await stage(rid)).stage === 'quotes', 'at vendor quotes');

  const pm = await login('9000000005');
  await quote(pm, rid, 'Civil and structural', v1, { 'OPC 53 grade cement': 395, 'River sand': 4800 });
  await pm.evaluate(id => A.go('req', id), rid);
  ok(/Send Civil and structural to Raunak/.test(await pm.evaluate(() => document.getElementById('app').innerText)), 'PM button says it sends Civil only');
  await pm.evaluate(id => A.toFinal(id), rid); await settle(pm);
  let st = await stage(rid);
  ok(st.stage === 'quotes' && st.extra.catState?.['Civil and structural'] === 'final', 'Civil with Raunak, requisition still with PM for Electrical: ' + JSON.stringify(st.extra.catState));
  ok((await q("select count(*)::int n from outbox where body like '%please confirm vendors for Civil%'"))[0].n >= 1, 'Raunak told on WhatsApp');

  const rk = await login('9000000008');
  ok(await rk.evaluate(id => pendingFor(me()).some(x => x.r?.id === id), rid), 'requisition is on Raunak\'s dashboard');
  await rk.evaluate(id => A.go('req', id), rid);
  const rt = await rk.evaluate(() => document.getElementById('app').innerText);
  ok(/Confirm vendors for Civil and structural/.test(rt) && !/Confirm vendors for Electrical/.test(rt), 'Raunak can confirm Civil only');
  ok(await rk.evaluate(() => document.querySelectorAll('.awpick input').length === 2), 'Raunak picks vendors for the 2 Civil items');
  await rk.evaluate(id => A.confirmCat(id, 'Civil and structural'), rid); await settle(rk);
  st = await stage(rid);
  ok(st.stage === 'quotes' && st.extra.catState?.['Civil and structural'] === 'issue', 'Civil confirmed, PO to be issued');
  ok((await q('select count(*)::int n from awards where req=$1', [rid]))[0].n === 2, 'two awards saved');
  ok(!(await rk.evaluate(id => pendingFor(me()).some(x => x.r?.id === id), rid)), 'off Raunak\'s dashboard after confirming');

  await fresh(pm); await pm.evaluate(id => A.go('req', id), rid);
  ok(/Issue PO for Civil and structural/.test(await pm.evaluate(() => document.getElementById('app').innerText)), 'PM sees Issue PO for Civil');
  await pm.evaluate(id => A.issueCat(id, 'Civil and structural'), rid); await settle(pm);
  const po1 = await q('select p.number, count(l.*)::int n from purchase_orders p join po_lines l on l.po=p.id where p.req=$1 group by p.number', [rid]);
  ok(po1.length === 1 && po1[0].n === 2, 'one PO with the 2 Civil items: ' + JSON.stringify(po1));
  st = await stage(rid);
  ok(st.stage === 'quotes' && !st.extra.catState?.['Civil and structural'], 'requisition stays with PM for Electrical');

  await pm.evaluate(id => { A.edStart(id); const it = tmp.edit.items.find(i => i.name === 'River sand'); it.qty = 8; A.edSave(); }, rid);
  ok(/already has a PO/.test(await pm.evaluate(() => document.getElementById('ed_err')?.textContent || '')), 'item with a PO cannot be edited');
  await pm.evaluate(() => { tmp.edit = null; render(); });

  await pm.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  const pv = await pm.evaluate(() => document.getElementById('app').innerText);
  ok(/PO issued/.test(pv), 'combined view marks the Civil items as PO issued');
  ok(!(await pm.evaluate(() => projMerge('JAI', 'Civil and structural').items.length)), 'ordered items not on a new combined vendor sheet');

  await quote(pm, rid, 'Electrical', v2, { 'Copper wire 1.5 sq mm': 1450 });
  await pm.evaluate(id => A.toFinal(id), rid); await settle(pm);
  ok((await stage(rid)).stage === 'final', 'last category sent: requisition goes to Raunak as usual');
  await fresh(rk); await rk.evaluate(id => A.go('req', id), rid);
  await rk.evaluate(id => A.confirmVendors(id), rid); await settle(rk);
  ok((await stage(rid)).stage === 'issue', 'Raunak confirmed Electrical');
  await fresh(pm); await pm.evaluate(id => A.issuePOs(id), rid); await settle(pm);
  const pos = await q('select p.number, array_agg(rl.name order by rl.name) items from purchase_orders p join po_lines l on l.po=p.id join req_lines rl on rl.id=l.line where p.req=$1 group by p.number order by p.number', [rid]);
  ok(pos.length === 2 && pos[1].items.join() === 'Copper wire 1.5 sq mm', 'second PO has only the wire: ' + JSON.stringify(pos));
  ok((await stage(rid)).stage === 'approved', 'requisition closed once every item has a PO');

  await browser.close(); await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
