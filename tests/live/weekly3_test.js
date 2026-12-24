// Test (24 Dec 2026 weekly update): brand and remark per item, recommend a partial vendor, extra material, hidden received items,
// spot purchase, Ravi raising requisitions and quoting for Kaveri Agro, material without a PO, rate history.
// Run on a freshly reset database (reset.sh, then 002 to 006), with the mock server started.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const BASE = process.env.BASE || 'http://localhost:8787';
const db = new Pool({ host: '/var/tmp/kgpg', port: 5433, user: 'postgres', database: process.env.DB || 'kgt' });
const q = async (s, a) => (await db.query(s, a)).rows;
let browser, fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const SHOTS = process.env.SHOTS; // folder for screenshots (optional)
async function shot(p, name, phone) { if (!SHOTS) return; await wait(300); if (phone) await p.setViewportSize({ width: 390, height: 844 }); await p.evaluate(() => window.scrollTo(0, 0)); await p.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); if (phone) await p.setViewportSize({ width: 1280, height: 900 }); }
async function login(mobile) {
  const page = await (await browser.newContext(SHOTS ? { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 } : {})).newPage();
  await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, r => r.abort());
  page.on('pageerror', e => { console.log('  PAGE ERROR', mobile, e.message); fails++; });
  page.on('console', m => { if (m.type() === 'error' && /42501|not allowed|cannot move|Not saved/i.test(m.text())) { console.log('  DB ERROR', mobile, m.text()); fails++; } });
  await page.goto(BASE);
  await page.fill('#lg_mob', mobile); await page.fill('#lg_pw', 'pass123'); await page.click('#lg_go');
  await page.waitForSelector('header.top', { timeout: 8000 });
  return page;
}
const settle = async p => { await p.evaluate(() => Live.flush()); await wait(150); };
const fresh = async p => { await p.reload(); await p.waitForSelector('header.top'); };
const txt = p => p.evaluate(() => document.getElementById('app').innerText);
const stage = async id => (await q('select stage, extra from requisitions where id=$1', [id]))[0];
async function quote(p, rid, cat, vid, rates) {
  const err = await p.evaluate(([rid, cat, vid, rates]) => { const r = R(rid), k = catsOf(r).indexOf(cat); A.addQuote(rid, k);
    document.getElementById('q_v').value = vid; document.getElementById('q_b').value = 'Any';
    r.items.filter(i => i.cat === cat).forEach(it => { document.getElementById('q_' + it.id).value = rates[it.name] ?? ''; });
    A.saveQuote(rid, k); return document.getElementById('q_err')?.textContent || ''; }, [rid, cat, vid, rates]);
  await settle(p); return err;
}
async function raise(p, items) {
  await fresh(p);
  await p.evaluate(([d, items]) => { A.go('newreq'); draft.deadline = d;
    items.forEach((x, i) => { if (i) A.dAdd(); draft.items[i] = { ...draft.items[i], ...x, areaType: 'entire', fromList: true }; }); A.submit(); }, [day(3), items]);
  await settle(p);
  return (await q('select id from requisitions order by number desc limit 1'))[0].id;
}
const asDb = async (role, sql, args) => { // run one statement as a person, straight on the database; returns the error text ('' when it worked)
  const id = (await q('select id from people where role=$1 order by mobile limit 1', [role]))[0].id, cl = await db.connect();
  try { await cl.query('begin'); await cl.query('set local role authenticated'); await cl.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: id, role: 'authenticated' })]);
    const r = await cl.query(sql, args); return r.rowCount ? '' : 'no rows'; } catch (e) { return e.message; } finally { await cl.query('rollback'); cl.release(); } };
const ids = (p, rid) => p.evaluate(id => Object.fromEntries(R(id).items.map(i => [i.name, i.id])), rid);
const poFor = async iid => (await q('select p.id, p.number, p.status, p.award_by, p.extra, v.name vendor from purchase_orders p join po_lines l on l.po=p.id join vendors v on v.id=p.vendor where l.line=$1', [iid]))[0];
const modalTxt = p => p.evaluate(() => document.getElementById('modal').innerText);
const phoneFits = async (p, name) => { await p.setViewportSize({ width: 390, height: 844 }); await wait(150); const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); await p.setViewportSize({ width: 1280, height: 900 }); ok(over <= 1, `phone: ${name} fits the screen (${over}px over)`); };

(async () => {
  browser = await chromium.launch();
  await q("insert into vendors(name, mobile) values ('Alpha Traders', '9800000001'), ('Beta Supply', '9800000002')");
  const va = (await q("select id from vendors where name='Alpha Traders'"))[0].id, vb = (await q("select id from vendors where name='Beta Supply'"))[0].id;
  const [sj, sk, ajay, pm, rk, rv] = await Promise.all(['9000000001', '9000000004', '9000000006', '9000000005', '9000000008', '9000000007'].map(login));
  const E = 'Electrical', T = 'Tools and consumables';

  // ---- 2 + 3: brand and remark per item in a quote; 5: recommend a partial vendor for everything
  const names = ['Switch 6A', 'Socket 16A', 'MCB 32A', 'Fan box', 'Conduit 25 mm'];
  const r1 = await raise(sj, [...names.map(n => ({ name: n, qty: 10, unit: 'pcs', cat: E })), { name: 'Wire nails', qty: 5, unit: 'kg', cat: T }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r1); await settle(ajay);
  await fresh(pm); const i1 = await ids(pm, r1);
  await pm.evaluate(([id, vid, i]) => { A.go('req', id); A.addQuote(id, catsOf(R(id)).indexOf('Electrical')); document.getElementById('q_v').value = vid;
    const set = (k, v) => { document.getElementById(k).value = v; };
    set('q_' + i['Switch 6A'], 50); set('qb_' + i['Switch 6A'], 'Havells'); set('q_' + i['Socket 16A'], 90); set('qb_' + i['Socket 16A'], 'Anchor'); set('qn_' + i['Socket 16A'], 'Ready stock only'); set('q_' + i['MCB 32A'], 200); set('qn_' + i['Fan box'], 'Not available'); }, [r1, va, i1]);
  ok(await pm.evaluate(() => [...document.querySelectorAll('.qbr')].every(e => e.offsetParent) && !document.getElementById('q_bw').offsetParent), 'brand field for every item by default');
  await pm.click('#q_same');
  ok(await pm.evaluate(() => [...document.querySelectorAll('.qbr')].every(e => !e.offsetParent) && document.getElementById('q_bw').offsetParent !== null), 'Same brand for all: item brand fields disappear');
  await pm.click('#q_same'); await phoneFits(pm, 'add quote form'); await shot(pm, '1-add-quote-brand-remarks'); 
  if (SHOTS) { await pm.setViewportSize({ width: 390, height: 844 }); await pm.screenshot({ path: SHOTS + '/1-add-quote-brand-remarks-phone.png' }); await pm.setViewportSize({ width: 1280, height: 900 }); }
  await pm.evaluate(id => A.saveQuote(id, catsOf(R(id)).indexOf('Electrical')), r1); await settle(pm);
  let qx = (await q('select extra from quotes where req=$1', [r1]))[0].extra;
  ok(qx.brands[i1['Switch 6A']] === 'Havells' && qx.brands[i1['Socket 16A']] === 'Anchor' && qx.notes[i1['Socket 16A']] === 'Ready stock only' && qx.notes[i1['Fan box']] === 'Not available', 'item brands and remarks saved');
  await pm.evaluate(([id, vid, i]) => { A.addQuote(id, catsOf(R(id)).indexOf('Electrical')); document.getElementById('q_v').value = vid; document.getElementById('q_same').click(); document.getElementById('q_b').value = 'Legrand';
    Object.entries({ 'Switch 6A': 60, 'Socket 16A': 80, 'MCB 32A': 210, 'Fan box': 40, 'Conduit 25 mm': 30 }).forEach(([n, x]) => { document.getElementById('q_' + i[n]).value = x; }); A.saveQuote(id, catsOf(R(id)).indexOf('Electrical')); }, [r1, vb, i1]); await settle(pm);
  await fresh(pm); await pm.evaluate(id => A.go('req', id), r1); let tx = await txt(pm);
  ok(/Havells/.test(tx) && /Ready stock only/.test(tx) && /Legrand/.test(tx) && /Recommend one vendor for all items/.test(tx), 'comparison shows brands, remarks and the recommend button');
  await pm.evaluate(id => A.rec([id], 'Electrical'), r1);
  ok(/Alpha Traders/.test(await modalTxt(pm)) && /Quoted 3 of 5/.test(await modalTxt(pm)) && !/Beta Supply/.test(await modalTxt(pm)), 'only the partial vendor is offered: 3 of 5');
  await shot(pm, '2-recommend-vendor');
  await pm.evaluate(() => { document.getElementById('rec_n').value = 'One delivery'; A.doRec(); }); await settle(pm);
  ok(await pm.evaluate(id => !smallCheck(R(id)).ok, r1), 'a recommendation always goes to Raunak');
  await pm.evaluate(id => A.toFinal(id), r1); await settle(pm);
  ok((await stage(r1)).extra.catState?.Electrical === 'final', 'Electrical sent to Raunak');
  await fresh(rk); await rk.evaluate(id => A.go('req', id), r1); tx = await txt(rk);
  ok(/recommends giving all Electrical items to Alpha Traders/.test(tx) && /Fan box, Conduit 25 mm/.test(tx) && /One delivery/.test(tx), 'Raunak sees the recommendation');
  await shot(rk, '3-raunak-recommendation');
  await rk.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); A.go('pcat', 'JAI|Electrical'); });
  ok(/recommends giving all Electrical/.test(await txt(rk)) && /No quote, recommended/.test(await txt(rk)), 'the combined approval screen shows it too');
  await phoneFits(rk, 'combined approval');
  await rk.evaluate(id => A.recPick([id], 'Electrical', false), r1); await settle(rk);
  ok(await rk.evaluate(([id, iid, vb]) => { const r = R(id); return awardOf(r, r.items.find(i => i.id === iid)).vendorId === vb; }, [r1, i1['Fan box'], vb]), 'Raunak can switch to the cheapest quotes instead');
  await rk.evaluate(id => { A.recPick([id], 'Electrical', true); A.confirmCat(id, 'Electrical'); }, r1); await settle(rk);
  await fresh(pm); await pm.evaluate(id => A.issueCat(id, 'Electrical'), r1); await settle(pm);
  const pa = await poFor(i1['Fan box']);
  let pl = await q('select l.line, l.rate::float rate, l.extra from po_lines l where l.po=$1', [pa.id]);
  ok(pa.vendor === 'Alpha Traders' && pl.length === 5 && pl.filter(x => x.rate === 0 && x.extra.nq === 'rec').length === 2 && pa.extra.rateMissing, 'one PO to Alpha for all 5, two without a rate');
  ok(pl.find(x => x.line === i1['Switch 6A']).extra.brand === 'Havells' && pl.find(x => x.line === i1['Socket 16A']).extra.brand === 'Anchor', 'PO carries each item\'s own brand');

  // ---- 7: more than ordered; 3: remark with the after-delivery rate; 1: received items hidden
  await fresh(sj); await sj.evaluate(id => { A.go('po', id); A.receipt(id); }, pa.id);
  await sj.evaluate(() => { document.getElementById('rc_0').value = 12; document.getElementById('rc_0').dispatchEvent(new Event('input')); });
  ok(/2 pcs more than ordered/.test(await modalTxt(sj)), 'storekeeper is warned about the extra');
  await sj.evaluate(id => { document.getElementById('rc_why').value = 'Full box'; A.doReceipt(id); }, pa.id); await settle(sj);
  let ex = (await q('select extra from purchase_orders where id=$1', [pa.id]))[0].extra.extra;
  ok(ex?.length === 1 && ex[0].qty === 2 && ex[0].stage === 'ajay_ok', 'extra 2 waits for Ajay');
  const forged = JSON.stringify({ extra: [{ ...ex[0], stage: 'approved' }] });
  ok(/cannot approve/.test(await asDb('store', "select app_update('purchase_orders', $1, '{}', $2)", [JSON.stringify({ id: pa.id }), forged])), 'database: storekeeper cannot approve their own extra');
  ok(/cannot approve/.test(await asDb('pm', "select app_update('purchase_orders', $1, '{}', $2)", [JSON.stringify({ id: pa.id }), forged])), 'database: manager cannot approve it either');
  await fresh(ajay); ok(await ajay.evaluate(() => pendingFor(me()).some(x => x.k === 'ex')), 'extra is on Ajay\'s Home');
  await ajay.evaluate(([p, e]) => A.exOk(p, e), [pa.id, ex[0].id]); await settle(ajay);
  const l0 = (await q("select l.qty::float qty, (select sum(qty)::float from receipts where po_line=l.id) rec from po_lines l where l.po=$1 and l.qty=12", [pa.id]))[0];
  ok(l0 && l0.rec === 12, 'Ajay approved: PO line and receipts are 12');
  await fresh(pm); await pm.evaluate(id => A.go('po', id), pa.id);
  await phoneFits(pm, 'add rates screen'); await shot(pm, '4-add-rates-remarks'); await shot(pm, '4-add-rates-remarks-phone', true);
  await pm.evaluate(id => { document.querySelectorAll('[id^=pr_r_]').forEach(e => { e.value = 35; }); document.querySelector('[id^=pr_n_]').value = 'Freight included'; A.poRates(id); }, pa.id); await settle(pm);
  pl = await q('select extra from po_lines where po=$1', [pa.id]);
  ok(pl.some(x => x.extra.rmk === 'Freight included') && (await poFor(i1['Fan box'])).status === 'closed', 'rates and remark saved, PO closed');
  await fresh(sj);
  ok(await sj.evaluate(id => !JSON.stringify(P(id)).includes('Freight included'), pa.id), 'storekeeper is not sent the rate remark');
  await sj.evaluate(id => A.go('req', id), r1); tx = await txt(sj);
  ok(/5 items already ordered and received are hidden/.test(tx) && !/Switch 6A/.test(tx.split('Remarks and history')[0]) && /Wire nails/.test(tx), 'received items hidden, pending item shown');
  await shot(sj, '5-received-items-hidden-phone', true);
  await sj.evaluate(id => showDone(id, true), r1); ok(/Switch 6A/.test((await txt(sj)).split('Remarks and history')[0]), 'Show brings them back');
  await fresh(pm); await pm.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  ok(!/Switch 6A/.test(await txt(pm)) && /Wire nails/.test(await txt(pm)), 'combined view hides received items too');

  // ---- 9: spot purchase
  const nail = i1['Wire nails'];
  await pm.evaluate(([id, iid]) => { A.go('req', id); A.spot([id], 'Tools and consumables', iid); }, [r1, nail]);
  await pm.evaluate(() => A.doSpot()); ok(/expected rate/.test(await modalTxt(pm)), 'spot purchase needs an expected rate');
  await pm.evaluate(() => { document.getElementById('sq_r_0').value = 100; A.spotTot(); });
  ok(/Expected total ₹500/.test(await modalTxt(pm)) && /needs no approval/.test(await modalTxt(pm)), '₹500 needs no approval'); await shot(pm, '6-spot-purchase');
  await pm.evaluate(() => A.doSpot()); await settle(pm);
  let sp = await poFor(nail);
  ok(sp && sp.extra.spot && sp.extra.rateMissing && sp.award_by === 'pm' && (await stage(r1)).stage === 'approved', 'spot purchase started at once, rates to come');
  ok(await pm.evaluate(id => pendingFor(me()).some(x => x.k === 'rates' && x.p.id === id), sp.id), 'manager is asked for the rates');
  ok((await q("select count(*)::int n from outbox where kind='PO to vendor' and body like '%' || $1 || '%'", [sp.number]))[0].n === 0, 'no PO is sent to a vendor');
  await fresh(pm); await pm.evaluate(id => { A.go('po', id); document.querySelector('[id^=pr_r_]').value = 3000; A.poRates(id); }, sp.id);
  ok(/Write the shop/.test(await txt(pm)), 'shop name is required');
  await shot(pm, '7-spot-rates');
  await pm.evaluate(id => { document.getElementById('pr_shop').value = 'Local Hardware'; A.poRates(id); }, sp.id); await settle(pm);
  sp = await poFor(nail); ok(sp.extra.spot.over && sp.extra.spot.shop === 'Local Hardware', 'actual cost ₹15,000 is above the limit: goes to Raunak');
  await fresh(sj); await sj.evaluate(id => { A.receipt(id); A.doReceipt(id); }, sp.id); await settle(sj);
  ok((await poFor(nail)).status === 'open', 'stays open until Raunak approves');
  await fresh(rk); ok(await rk.evaluate(id => pendingFor(me()).some(x => x.k === 'spot' && x.p.id === id), sp.id), 'on Raunak\'s Home');
  await rk.evaluate(id => A.spotOk(id), sp.id); await settle(rk);
  ok((await poFor(nail)).status === 'closed' && (await stage(r1)).stage === 'closed', 'approved: spot purchase and requisition closed');

  // above the limit: Raunak first; the other quote stays available
  const r2 = await raise(sj, [{ name: 'Drill machine', qty: 3, unit: 'pcs', cat: T }, { name: 'Chisel', qty: 4, unit: 'pcs', cat: T }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r2); await settle(ajay);
  await fresh(pm); const i2 = await ids(pm, r2); await quote(pm, r2, T, va, { 'Drill machine': 3900 });
  const spot2 = async () => { await pm.evaluate(([id, iid]) => { A.spot([id], 'Tools and consumables', iid); const k = tmp.spot.rows.findIndex(x => x[1] === iid); document.getElementById('sq_r_' + k).value = 4000; A.spotTot(); }, [r2, i2['Drill machine']]); };
  await spot2(); ok(/Raunak must approve/.test(await modalTxt(pm)), '₹12,000 needs Raunak first');
  await pm.evaluate(() => A.doSpot()); await settle(pm);
  ok(!(await poFor(i2['Drill machine'])) && (await stage(r2)).extra.urg[i2['Drill machine']] === 'final', 'nothing bought yet, with Raunak');
  await fresh(rk); await rk.evaluate(id => A.go('req', id), r2); ok(/Approve spot purchase of Drill machine/.test(await txt(rk)), 'Raunak sees the spot request'); await shot(rk, '8-raunak-spot-approval');
  await rk.evaluate(id => { A.urgMore(id); document.getElementById('umq').value = 'Get a quote'; A.doUrgMore(); }, r2); await settle(rk);
  ok((await q("select count(*)::int n from quotes where req=$1 and extra->>'noQuote'='spot'", [r2]))[0].n === 0, 'sent back: the spot request is removed');
  await fresh(pm); await spot2(); await pm.evaluate(() => A.doSpot()); await settle(pm);
  await fresh(rk); await rk.evaluate(id => A.urgOk(id), r2); await settle(rk);
  await fresh(pm); await pm.evaluate(id => A.go('req', id), r2); ok(/Start spot purchase of Drill machine/.test(await txt(pm)), 'manager can start it after approval');
  await pm.evaluate(id => A.urgIssue(id), r2); await settle(pm);
  sp = await poFor(i2['Drill machine']); ok(sp.extra.spot.ok && /market/.test(sp.vendor) && (await q('select rate::float r from po_lines where po=$1', [sp.id]))[0].r === 0, 'approved spot purchase started, no rate yet: ' + JSON.stringify([sp.vendor, sp.extra.spot]));
  await pm.evaluate(id => { A.go('po', id); document.querySelector('[id^=pr_r_]').value = 4100; document.getElementById('pr_shop').value = 'Tool House'; A.poRates(id); }, sp.id); await settle(pm);
  ok(!(await poFor(i2['Drill machine'])).extra.spot.over, 'no second approval when Raunak already approved');
  ok(await pm.evaluate(id => pendItems(R(id)).map(i => i.name).join() === 'Chisel', r2), 'the chisel is still pending');

  // ---- 4 + 10: Ravi raises requisitions and adds quotes, Kaveri Agro only
  await rv.evaluate(() => A.go('newreq')); ok(/Kaveri Agro/.test(await txt(rv)) && /straight to Ajay/.test(await txt(rv)), 'Ravi has the new requisition form for Kaveri Agro');
  const r3 = await raise(rv, [{ name: 'Ball bearing 6204', qty: 6, unit: 'pcs', cat: 'Machinery spares' }, { name: 'V belt B52', qty: 4, unit: 'pcs', cat: 'Machinery spares' }]);
  const q3 = (await q('select r.number, r.stage, r.site, p.role from requisitions r join people p on p.id=r.raised_by where r.id=$1', [r3]))[0];
  ok(q3.site === 'KAL' && q3.stage === 'ajay_ok' && q3.role === 'ravi', 'Ravi\'s requisition goes straight to Ajay: ' + JSON.stringify(q3)); await shot(rv, '9-ravi-new-requisition');
  await fresh(ajay); await ajay.evaluate(id => { A.sendBack(id); document.getElementById('sb').value = 'Which make?'; A.doSendBack(id); }, r3); await settle(ajay);
  await fresh(rv); ok(await rv.evaluate(id => pendingFor(me()).some(x => x.r?.id === id), r3), 'a sent-back requisition returns to Ravi');
  await rv.evaluate(id => { A.go('req', id); document.getElementById('reply').value = 'SKF'; A.resubmit(id); }, r3); await settle(rv);
  ok((await stage(r3)).stage === 'ajay_ok', 'Ravi replied, back with Ajay');
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r3); await settle(ajay);
  await fresh(rv); await rv.evaluate(id => A.go('req', id), r3); tx = await txt(rv);
  ok(/Add quote/.test(tx) && !/Send comparison/.test(tx) && !/Spot purchase/.test(tx), 'Ravi sees Add quote, but not the manager\'s other steps');
  await quote(rv, r3, 'Machinery spares', va, { 'Ball bearing 6204': 250 });
  await rv.evaluate(id => { const r = R(id); A.addQuote(id, 0); tmp.newVendor = { name: 'Gamma Bearings', gstin: '', phone: '' }; const o = document.createElement('option'); o.value = '__new'; document.getElementById('q_v').prepend(o); document.getElementById('q_v').value = '__new'; document.getElementById('q_' + r.items[1].id).value = 90; A.saveQuote(id, 0); }, r3); await settle(rv);
  ok((await q("select count(*)::int n from quotes where req=$1 and extra->>'by'='ravi'", [r3]))[0].n === 2 && (await q("select count(*)::int n from vendors where name='Gamma Bearings'"))[0].n === 1, 'Ravi\'s quotes saved, one from a new vendor');
  await rv.evaluate(id => { const c = 'Machinery spares'; A.delQuote(id, 0, R(id).quotes[c][1].id); }, r3); await settle(rv);
  ok((await q('select count(*)::int n from quotes where req=$1', [r3]))[0].n === 1, 'Ravi can remove a quote they added');
  await fresh(pm); await pm.evaluate(id => A.go('req', id), r3); ok(/Added by Ravi/.test(await txt(pm)), 'manager sees who added it');
  ok(/row-level security/.test(await asDb('ravi', "insert into quotes(req, vendor, gst_pct, extra) values ($1, $2, 18, '{\"by\":\"ravi\"}')", [r2, va])), 'database: Ravi cannot quote on a Jaigaon requisition');
  ok(/Kaveri Agro only/.test(await asDb('ravi', "insert into requisitions(number, site, stage) values ('x', 'JAI', 'ajay_ok')")), 'database: Ravi cannot raise for Jaigaon');
  ok(/must start/.test(await asDb('store', "insert into requisitions(number, site, stage) values ('x', (select site from people where id=auth.uid()), 'quotes')")), 'database: a storekeeper\'s requisition still starts at the first approval');

  // ---- 8: material without a PO
  const np = async (p, item) => { await fresh(p); await p.evaluate(item => { const c = document.createElement('canvas'); c.width = c.height = 20; A.go('npn'); Object.assign(tmp.npd, { vendor: 'Unknown Traders', challan: 'DC-9', photo: c.toDataURL('image/jpeg') }); tmp.npd.items = [{ name: item, qty: 5, unit: 'pcs' }]; A.npSubmit(); }, item); await settle(p); return (await q('select * from no_po_receipts order by created_at desc limit 1'))[0]; };
  let n1 = await np(sj, 'Paint brush'); ok(/^KG\/JAI\/NP\/\d{4}\/001$/.test(n1.number) && n1.stage === 'pm' && n1.photo_path, 'recorded with a number and photo, with the manager: ' + n1.number);
  await fresh(pm); await pm.evaluate(id => A.go('npx', id), n1.id); ok(await pm.evaluate(() => !document.querySelector('input[name=npauth][value=ravi]')), 'Ravi is not offered for Jaigaon');
  ok(/only Kaveri Agro/.test(await asDb('pm', "update no_po_receipts set stage='auth', auth_role='ravi' where id=$1", [n1.id])), 'database: Ravi cannot be chosen for Jaigaon');
  ok(/Only the procurement|cannot move/.test(await asDb('pm', "update no_po_receipts set stage='accepted', auth_role='ajay' where id=$1", [n1.id])), 'database: it cannot skip the acceptance step');
  await pm.evaluate(id => { document.querySelector('input[name=npauth][value=ajay]').checked = true; A.npFwd(id); }, n1.id); await settle(pm);
  ok(/cannot move/.test(await asDb('pm', "update no_po_receipts set stage='accepted' where id=$1", [n1.id])), 'database: the manager cannot accept it');
  await fresh(ajay); await ajay.evaluate(id => A.npOk(id), n1.id); await settle(ajay);
  ok((await q('select stage from no_po_receipts where id=$1', [n1.id]))[0].stage === 'accepted' && (await q("select count(*)::int n from stock_items s join stock_moves m on m.stock_item=s.id where s.name='Paint brush'"))[0].n === 1, 'Ajay accepted: in stock');
  n1 = await np(sk, 'Gasket'); await fresh(pm); await pm.evaluate(id => { A.go('npx', id); document.querySelector('input[name=npauth][value=ravi]').checked = true; A.npFwd(id); }, n1.id); await settle(pm);
  await fresh(rv); await rv.evaluate(id => { A.npNo(id); document.getElementById('npno').value = 'Not ours'; A.doNpNo(id); }, n1.id); await settle(rv);
  ok((await q('select stage from no_po_receipts where id=$1', [n1.id]))[0].stage === 'declined', 'Ravi declined Kaveri Agro material');
  await fresh(sj); ok(await sj.evaluate(() => S.np.length === 1), 'a storekeeper sees only their own site\'s records');

  // ---- 6: rate history
  await fresh(pm); await pm.evaluate(() => { rh.q = 'Socket 16A'; A.go('rates'); }); tx = await txt(pm);
  ok(/Alpha Traders/.test(tx) && /Beta Supply/.test(tx) && /Anchor/.test(tx), 'rate history lists both vendors with the right brand'); await shot(pm, '10-rate-history');
  await sj.evaluate(() => A.go('rates')); ok(!/Alpha Traders/.test(await txt(sj)), 'storekeepers cannot open rate history');

  await browser.close(); await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
