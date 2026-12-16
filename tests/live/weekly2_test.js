// Test (12 Dec 2026 weekly update): partial quotes, items not quoted (last rate / without quote), very urgent item,
// PM adds quotes after "Let procurement manager decide", PO auto-close, list filters, site purchases.
// Run on a freshly reset database (reset.sh, then 002, 003, 004 and 005), with the mock server started.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const BASE = 'http://localhost:8787';
const db = new Pool({ host: '/var/tmp/kgpg', port: 5433, user: 'postgres', database: 'kgt' });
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

(async () => {
  browser = await chromium.launch();
  await q("insert into vendors(name, mobile) values ('Shree Traders', '9800000001'), ('Bijli Ghar', '9800000002')");
  const v1 = (await q("select id from vendors where name='Shree Traders'"))[0].id, v2 = (await q("select id from vendors where name='Bijli Ghar'"))[0].id;
  const sj = await login('9000000001'), ajay = await login('9000000006'), pm = await login('9000000005'), rk = await login('9000000008');

  // History: nails at 80 and PVC tape at 25 were ordered before (last order rates)
  const r0 = await raise(sj, [{ name: 'Wire nails', qty: 2, unit: 'kg', cat: 'Tools and consumables' }, { name: 'PVC tape', qty: 10, unit: 'pcs', cat: 'Electrical' }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r0); await settle(ajay);
  await fresh(pm); await quote(pm, r0, 'Tools and consumables', v1, { 'Wire nails': 80 }); await quote(pm, r0, 'Electrical', v1, { 'PVC tape': 25 });
  await pm.evaluate(id => A.toFinal(id), r0); await settle(pm);
  await fresh(rk); await rk.evaluate(id => A.confirmVendors(id), r0); await settle(rk);
  await fresh(pm); await pm.evaluate(id => A.issuePOs(id), r0); await settle(pm);
  ok((await stage(r0)).stage === 'approved', 'history requisition ordered');

  const r1 = await raise(sj, [{ name: 'OPC 53 grade cement', qty: 400, unit: 'bags', cat: 'Civil and structural' }, { name: 'River sand', qty: 6, unit: 'brass', cat: 'Civil and structural' },
    { name: 'Wire nails', qty: 5, unit: 'kg', cat: 'Tools and consumables' }, { name: 'Copper wire 1.5 sq mm', qty: 10, unit: 'coils', cat: 'Electrical' }, { name: 'PVC tape', qty: 20, unit: 'pcs', cat: 'Electrical' }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r1); await settle(ajay);
  ok((await stage(r1)).stage === 'quotes', 'r1 at vendor quotes');

  // 11: partial quote
  await fresh(pm);
  ok(/at least one rate/.test(await quote(pm, r1, 'Civil and structural', v1, {})), 'a quote with no rate at all is refused');
  await quote(pm, r1, 'Civil and structural', v1, { 'OPC 53 grade cement': 395 });
  ok((await q("select count(*)::int n from quote_lines ql join quotes x on x.id=ql.quote where x.req=$1", [r1]))[0].n === 1, 'partial quote saved with only the quoted item');
  await quote(pm, r1, 'Civil and structural', v2, { 'OPC 53 grade cement': 390, 'River sand': 4800 });
  await pm.evaluate(id => A.go('req', id), r1);
  ok(/Some items not quoted/.test(await txt(pm)), 'comparison marks the partial quote');

  // 10: very urgent single item from the combined view
  await pm.evaluate(() => { A.go('reqs'); A.reqMode('proj'); A.reqProj('JAI'); });
  const r1items = await pm.evaluate(id => Object.fromEntries(R(id).items.map(i => [i.name, i.id])), r1);
  ok(await pm.evaluate(() => document.querySelectorAll('label.vu input').length >= 2), 'PM sees Very urgent tick boxes on quoted items');
  if (SHOTS) { await pm.evaluate(([id, iid]) => A.urgTick(id, iid, true), [r1, r1items['OPC 53 grade cement']]); await pm.evaluate(() => document.querySelector('.pcat')?.scrollIntoView()); await shot(pm, '1-very-urgent-tick-pm'); }
  await pm.evaluate(([id, iid]) => { A.urgTick(id, iid, true); A.urgSend('JAI', 'Civil and structural'); }, [r1, r1items['OPC 53 grade cement']]); await settle(pm);
  let st = await stage(r1);
  ok(st.stage === 'quotes' && st.extra.urg?.[r1items['OPC 53 grade cement']] === 'final' && !st.extra.catState?.['Civil and structural'], 'only the cement went to Raunak: ' + JSON.stringify(st.extra.urg));
  await fresh(rk);
  ok(await rk.evaluate(id => pendingFor(me()).some(x => x.r?.id === id), r1), 'very urgent item is on Raunak\'s dashboard');
  await rk.evaluate(id => A.go('req', id), r1);
  ok(/Very urgent, sent ahead/.test(await txt(rk)), 'Raunak sees the very urgent box');
  await shot(rk, '2-very-urgent-raunak');
  await rk.evaluate(id => A.urgOk(id), r1); await settle(rk);
  ok((await stage(r1)).extra.urg?.[r1items['OPC 53 grade cement']] === 'issue', 'Raunak confirmed the very urgent vendor');
  await fresh(pm); await pm.evaluate(id => A.urgIssue(id), r1); await settle(pm);
  let pos = await q("select p.number, p.vendor, array_agg(rl.name) items from purchase_orders p join po_lines l on l.po=p.id join req_lines rl on rl.id=l.line where rl.req=$1 group by p.number, p.vendor", [r1]);
  ok(pos.length === 1 && pos[0].items.join() === 'OPC 53 grade cement' && pos[0].vendor === v2, 'very urgent PO has only the cement, cheapest vendor: ' + JSON.stringify(pos));
  st = await stage(r1);
  ok(st.stage === 'quotes' && !Object.keys(st.extra.urg || {}).length, 'requisition stays with PM for the rest');

  // 5: PM orders a not-quoted item at its last order rate, no approval
  await pm.evaluate(id => { A.go('req', id); tmp.nqShow = { [id + '|Tools and consumables']: 1 }; render(); }, r1);
  ok(/Order now at last rate ₹80/.test(await txt(pm)), 'PM sees "Order now at last rate" for nails');
  await shot(pm, '3-pm-not-quoted-options');
  await pm.evaluate(([id, iid]) => { A.lastOrder(id, iid); A.doLastOrder(id, iid); }, [r1, r1items['Wire nails']]); await settle(pm);
  const nailPO = await q("select p.id, p.number, p.award_by, l.rate::float rate, p.extra from purchase_orders p join po_lines l on l.po=p.id where l.line=$1", [r1items['Wire nails']]);
  ok(nailPO.length === 1 && nailPO[0].rate === 80 && nailPO[0].award_by === 'pm' && nailPO[0].extra.lastRate, 'nails PO at last rate 80 by PM: ' + JSON.stringify(nailPO));
  ok((await q("select count(*)::int n from outbox where body like '%For your information%last order rate%'"))[0].n === 1, 'Raunak informed');

  // 7: PM asks Raunak to approve the copper wire without a quote
  await pm.evaluate(([id, iid]) => { A.nqManual([[id, iid]]); document.getElementById('nq_v').value = Object.values(S.vendors).find(v => v.name === 'Bijli Ghar').id; document.getElementById('nq_r').value = 1500; A.doNqManual(); }, [r1, r1items['Copper wire 1.5 sq mm']]); await settle(pm);
  ok((await q("select count(*)::int n from quotes where req=$1 and extra->>'noQuote'='manual'", [r1]))[0].n === 1, 'without-quote entry saved for Raunak');
  ok(await pm.evaluate(id => !smallCheck(R(id)).ok, r1), 'small-order rule does not cover items without a quote');
  await pm.evaluate(id => A.toFinal(id), r1); await settle(pm);
  ok((await stage(r1)).stage === 'final', 'PM sent the rest to Raunak (PVC tape not quoted)');

  // 4: Raunak sees PVC tape "Not quoted" and chooses the last order rate
  await fresh(rk); await rk.evaluate(id => A.go('req', id), r1);
  const rt = await txt(rk);
  ok(/Not quoted/.test(rt) && /Use last rate ₹25/.test(rt) && /No quote/.test(rt), 'Raunak sees Not quoted, Use last rate, and the without-quote column');
  await shot(rk, '4-raunak-not-quoted');
  await rk.evaluate(id => A.confirmVendors(id), r1); await settle(rk);
  ok((await stage(r1)).stage === 'final', 'cannot confirm while PVC tape has no rate');
  await rk.evaluate(([id, iid]) => A.nqLast([[id, iid]]), [r1, r1items['PVC tape']]);
  await rk.evaluate(id => A.confirmVendors(id), r1); await settle(rk);
  ok((await stage(r1)).stage === 'issue', 'Raunak confirmed with the last rate for PVC tape');
  await fresh(pm); await pm.evaluate(id => A.issuePOs(id), r1); await settle(pm);
  pos = await q("select rl.name, l.rate::float rate, l.extra->>'nq' nq from po_lines l join req_lines rl on rl.id=l.line where rl.req=$1 order by rl.name", [r1]);
  ok(pos.length === 5 && pos.find(x => x.name === 'PVC tape').rate === 25 && pos.find(x => x.name === 'PVC tape').nq === 'last' && pos.find(x => x.name === 'Copper wire 1.5 sq mm').rate === 1500, 'all 5 items on POs with the right rates: ' + JSON.stringify(pos));
  ok((await stage(r1)).stage === 'approved', 'r1 finished');

  // 16 Dec: Raunak confirms the quoted items and sends the not-quoted ones back to the PM
  const r4 = await raise(sj, [{ name: 'Drill bit 8 mm', qty: 5, unit: 'pcs', cat: 'Tools and consumables' }, { name: 'Hammer drill', qty: 1, unit: 'pcs', cat: 'Tools and consumables' }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r4); await settle(ajay);
  await fresh(pm); await quote(pm, r4, 'Tools and consumables', v1, { 'Hammer drill': 4200 }); await pm.evaluate(id => A.toFinal(id), r4); await settle(pm);
  await fresh(rk); await rk.evaluate(id => { A.go('req', id); A.confirmVendors(id); }, r4);
  ok(/Confirm 1 quoted item/.test(await rk.evaluate(() => document.getElementById('modal').innerText)), 'Raunak is offered to confirm the quoted item');
  await rk.evaluate(() => A.doSplit()); await settle(rk);
  st = await stage(r4);
  const r4i = await rk.evaluate(id => Object.fromEntries(R(id).items.map(i => [i.name, i.id])), r4);
  ok(st.stage === 'quotes' && st.extra.urg?.[r4i['Hammer drill']] === 'issue', 'quoted item confirmed, requisition back with PM: ' + JSON.stringify(st.extra.urg));
  await fresh(pm); await pm.evaluate(id => A.go('req', id), r4);
  ok(/Vendors confirmed by Raunak/.test(await txt(pm)), 'PM sees the confirmed item to issue');
  await pm.evaluate(id => A.urgIssue(id), r4); await settle(pm);
  ok((await q("select count(*)::int n from po_lines where line=$1", [r4i['Hammer drill']]))[0].n === 1 && (await stage(r4)).stage === 'quotes', 'PO issued for the hammer drill; drill bit still with PM');

  // 16 Dec: "Order without quote" with the rate left blank; PM adds the rate after delivery, then the requisition closes
  await pm.evaluate(([id, iid, vid]) => { A.nqManual([[id, iid]]); document.getElementById('nq_v').value = vid; document.getElementById('nq_r').value = ''; }, [r4, r4i['Drill bit 8 mm'], v1]);
  await shot(pm, '10-order-without-quote-blank-rate');
  await pm.evaluate(() => A.doNqManual()); await settle(pm);
  ok(!(await pm.evaluate(() => document.getElementById('nq_err')?.textContent || '')), 'blank rate accepted');
  await pm.evaluate(id => A.toFinal(id), r4); await settle(pm);
  ok((await stage(r4)).stage === 'final', 'drill bit sent to Raunak without a rate');
  await fresh(rk); await rk.evaluate(id => A.go('req', id), r4);
  ok(/Rate after delivery/.test(await txt(rk)), 'Raunak sees "Rate after delivery"');
  await shot(rk, '11-raunak-rate-after-delivery');
  await rk.evaluate(id => A.confirmVendors(id), r4); await settle(rk);
  ok((await stage(r4)).stage === 'issue', 'Raunak approved ordering without a rate');
  await fresh(pm); await pm.evaluate(id => A.issuePOs(id), r4); await settle(pm);
  const bpo = (await q("select p.id, p.extra, l.rate::float rate from purchase_orders p join po_lines l on l.po=p.id where l.line=$1", [r4i['Drill bit 8 mm']]))[0];
  ok(bpo && bpo.rate === 0 && bpo.extra.rateMissing === true, 'PO issued with no rate: ' + JSON.stringify(bpo));
  await fresh(sj); await sj.evaluate(id => { A.receipt(id); A.doReceipt(id); }, bpo.id); await settle(sj);
  ok((await q('select status from purchase_orders where id=$1', [bpo.id]))[0].status === 'open', 'stays open after delivery until rate added');
  await fresh(pm); await pm.evaluate(id => { A.go('po', id); document.querySelector('[id^=pr_r_]').value = 45; A.poRates(id); }, bpo.id); await settle(pm);
  ok((await q('select status from purchase_orders where id=$1', [bpo.id]))[0].status === 'closed', 'PO closed after rate added');

  // 9: Raunak lets the PM decide; the PM can still add quotes
  const r2 = await raise(sj, [{ name: 'PVC pipe 4 inch', qty: 20, unit: 'pcs', cat: 'Plumbing and sanitary' }]);
  await fresh(ajay); await ajay.evaluate(id => A.approve(id), r2); await settle(ajay);
  await fresh(pm); await quote(pm, r2, 'Plumbing and sanitary', v1, { 'PVC pipe 4 inch': 300 }); await pm.evaluate(id => A.toFinal(id), r2); await settle(pm);
  await fresh(rk); await rk.evaluate(id => A.pmDecide(id), r2); await settle(rk);
  await fresh(pm); await pm.evaluate(id => A.go('req', id), r2);
  ok((await stage(r2)).stage === 'issue' && /Add quote/.test(await txt(pm)), 'PM still has Add quote after Raunak handed it over');
  await quote(pm, r2, 'Plumbing and sanitary', v2, { 'PVC pipe 4 inch': 290 });
  ok((await q('select count(*)::int n from quotes where req=$1', [r2]))[0].n === 2, 'second quote saved at the PM-decides step');

  // 8: a fully received PO closes by itself and leaves the Active list
  const nailId = nailPO[0].id;
  await fresh(sj); await sj.evaluate(id => { A.receipt(id); A.doReceipt(id); }, nailId); await settle(sj);
  ok((await q('select status from purchase_orders where id=$1', [nailId]))[0].status === 'closed', 'fully received PO closed automatically');
  await sj.evaluate(() => A.go('pos'));
  ok(await sj.evaluate(id => !poList().some(p => p.id === id), nailId), 'closed PO not in the Active list');
  ok(await sj.evaluate(id => { lf.pos.st = 'done'; return poList().some(p => p.id === id); }, nailId), 'closed PO under Fully received or closed');

  // 16 Dec: PO issued without rates (ordered directly): after delivery the PM adds rates, then PO and requisition close
  const r3 = await raise(sj, [{ name: 'Binding wire', qty: 50, unit: 'kg', cat: 'Steel and reinforcement' }]);
  await fresh(ajay); await ajay.evaluate(id => { A.direct(id); A.doDirect(id); }, r3); await settle(ajay);
  await fresh(pm); await pm.evaluate(([id, vid]) => { A.go('req', id); document.getElementById('dv_v').value = vid; A.doDirectPO(id); }, [r3, v1]); await settle(pm);
  const dpo = (await q("select p.id, p.extra from purchase_orders p join po_lines l on l.po=p.id join req_lines rl on rl.id=l.line where rl.req=$1", [r3]))[0];
  ok(dpo && dpo.extra.rateMissing === true, 'direct PO without rates is marked');
  await fresh(sj); await sj.evaluate(id => { A.receipt(id); A.doReceipt(id); }, dpo.id); await settle(sj);
  ok((await q('select status, extra from purchase_orders where id=$1', [dpo.id]))[0].status === 'open', 'PO without rates stays open after full delivery');
  await fresh(pm);
  ok(await pm.evaluate(id => pendingFor(me()).some(x => x.k === 'rates' && x.p.id === id), dpo.id), 'PM is asked to add rates');
  await pm.evaluate(id => A.go('po', id), dpo.id); await shot(pm, '9-add-rates-pm');
  await pm.evaluate(id => { document.querySelector('[id^=pr_r_]').value = 72; A.poRates(id); }, dpo.id); await settle(pm);
  ok((await q('select status from purchase_orders where id=$1', [dpo.id]))[0].status === 'closed' && (await q('select rate::float r from po_lines where po=$1', [dpo.id]))[0].r === 72, 'rates saved, PO closed');
  ok((await stage(r3)).stage === 'closed', 'requisition closed after rates were added');

  // 6: date filter and sort
  await fresh(pm);
  if (SHOTS) { await pm.evaluate(() => { lf.pos.st = 'all'; A.go('pos'); }); await shot(pm, '5-po-list-filters'); await pm.evaluate(() => { lf.pos.st = 'active'; A.go('reqs'); }); await shot(pm, '6-requisitions-date-sort'); }
  ok(await pm.evaluate(d => { lf.reqs.from = d; return !reqListHtml().includes('KG/JAI'); }, day(2)), 'requisition date filter hides older ones');
  ok(await pm.evaluate(() => { lf.reqs.from = ''; lf.reqs.sort = 'old'; const h = reqListHtml(); return h.indexOf('KG/JAI/2026/001') < h.indexOf('KG/JAI/2026/002'); }), 'oldest-first sort');

  // 3: site purchase at Kaveri Agro: storekeeper records, Ravi then Ajay approve, stock goes up
  const sk = await login('9000000004');
  await sk.evaluate(() => A.go('spn'));
  const mk = async (amt) => sk.evaluate(async a => { const c = document.createElement('canvas'); c.width = 20; c.height = 20; c.getContext('2d').fillRect(0, 0, 9, 9);
    tmp.spd = { vendor: 'Local Hardware', phone: '', billNo: 'B-17', billDate: new Date().toISOString().slice(0, 10), why: 'Pump repair', bill: c.toDataURL('image/jpeg'), items: [{ name: 'Gland packing rope', qty: 2, unit: 'kg', cat: 'Machinery spares', amount: a }] };
    A.spSubmit(); return document.getElementById('sperr')?.textContent || ''; }, amt);
  ok(/above the ₹10,000 limit/.test(await mk(12000)), 'over ₹10,000 refused');
  if (SHOTS) { await sk.evaluate(() => { tmp.spd.items[0].amount = 900; tmp.spd.items.push({ name: 'Grease', qty: 1, unit: 'kg', cat: 'Lubricants and fuel', amount: 240 }); A.go('spn'); document.getElementById('sperr').textContent = ''; }); await shot(sk, '7-site-purchase-form-phone', true); await sk.evaluate(() => { tmp.spd.items.pop(); }); }
  await mk(900); await settle(sk);
  let sp = await q('select * from site_purchases');
  ok(sp.length === 1 && /^KG\/KAL\/SP\/\d{4}\/001$/.test(sp[0].number) && sp[0].stage === 'ravi_ok' && sp[0].bill_path, 'site purchase saved with number, bill photo, with Ravi: ' + JSON.stringify(sp.map(x => [x.number, x.stage, x.bill_path])));
  await fresh(ajay);
  ok(await ajay.evaluate(() => !pendingFor(me()).some(x => x.k === 'sp')), 'not on Ajay\'s list before Ravi');
  const rv = await login('9000000007');
  ok(await rv.evaluate(() => pendingFor(me()).some(x => x.k === 'sp')), 'on Ravi\'s dashboard');
  if (SHOTS) { await rv.evaluate(id => A.go('spx', id), sp[0].id); await wait(800); await shot(rv, '8-site-purchase-ravi-approves'); }
  await rv.evaluate(id => A.spOk(id), sp[0].id); await settle(rv);
  ok((await q('select stage from site_purchases'))[0].stage === 'ajay_ok', 'Ravi approved, now with Ajay');
  await fresh(ajay); await ajay.evaluate(id => A.spOk(id), sp[0].id); await settle(ajay);
  ok((await q('select stage from site_purchases'))[0].stage === 'approved', 'Ajay approved');
  ok((await q("select count(*)::int n from stock_items s join stock_moves m on m.stock_item=s.id where s.site='KAL' and s.name='Gland packing rope'"))[0].n === 1, 'item added to Kaveri Agro stock');
  await fresh(sj);
  ok(await sj.evaluate(() => !(S.sp || []).length), 'Jaigaon storekeeper does not see Kaveri Agro site purchases');
  let blocked = false;
  const aj = (await q("select id from people where role='ajay'"))[0].id, cl = await db.connect();
  try { await cl.query('begin'); await cl.query('set local role authenticated'); await cl.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: aj, role: 'authenticated' })]);
    await cl.query("update site_purchases set stage='ravi_ok'"); } catch (e) { blocked = /cannot move/.test(e.message); } finally { await cl.query('rollback'); cl.release(); }
  ok(blocked, 'database refuses moving an approved site purchase back');

  await browser.close(); await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
