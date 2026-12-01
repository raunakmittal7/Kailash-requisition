// Test of the weekly update (2026-12-01) against the local mock Supabase with migration 003.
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
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route(/fonts\.googleapis|fonts\.gstatic|cdn\.jsdelivr/, r => r.abort());
  page.on('pageerror', e => { console.log('  PAGE ERROR', mobile, e.message); fails++; });
  page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|net::|status of 40[04]/.test(m.text())) console.log('  console', mobile, m.text()); });
  await page.goto(BASE);
  await page.fill('#lg_mob', mobile); await page.fill('#lg_pw', 'pass123'); await page.click('#lg_go');
  await page.waitForSelector('header.top', { timeout: 8000 });
  return page;
}
const settle = p => p.evaluate(() => Live.flush());
const modalText = p => p.evaluate(() => document.getElementById('modal').hidden ? '' : document.getElementById('modal').innerText);
const reload = async p => { await p.reload(); await p.waitForSelector('header.top'); };
const reqId = async no => (await q('select id from requisitions where number=$1', [no]))[0]?.id;
const line = async (rid, name) => (await q('select qty, unit, sub_unit, extra from req_lines where req=$1 and name=$2', [rid, name]))[0];

// The storekeeper fills one item row through the screen's own handlers.
async function fill(p, i, name, qty, unit, cat) {
  await p.evaluate(([i, name]) => { A.dName(i, name); A.dNameDone(i); }, [i, name]);
  await p.evaluate(([i, qty, unit, cat]) => { const it = draft.items[i]; it.qty = qty; if (unit && !it.unit) it.unit = unit; if (cat && !it.cat) it.cat = cat; if (!it.areaType) it.areaType = 'entire'; }, [i, qty, unit, cat]);
}

(async () => {
  browser = await chromium.launch();
  await q("insert into vendors(name, mobile) values ('Shree Traders', '9800000001')");

  // ---------- Storekeeper (Jaigaon): fixed item rules, area for all, draft, send ----------
  const sj = await login('9000000001');
  ok(await sj.evaluate(() => document.querySelectorAll('button.tile').length > 0), 'dashboard boxes are buttons');
  await sj.evaluate(d => { A.go('newreq'); draft.deadline = d; }, day(5));
  await fill(sj, 0, 'MS square pipe', 30);
  const pipe = await sj.evaluate(() => ({ unit: draft.items[0].unit, sub: draft.items[0].subUnit, cat: draft.items[0].cat }));
  ok(pipe.unit === 'pcs' && pipe.sub === '20 ft' && pipe.cat === 'Steel and reinforcement', 'MS square pipe fills pcs, 20 ft, Steel (not raw material): ' + JSON.stringify(pipe));
  await sj.evaluate(() => A.dAdd());
  await fill(sj, 1, 'Cement', 100, 'bags', 'Civil and structural');
  await sj.evaluate(() => { A.allArea('type', 'specific'); A.allArea('name', 'Tower A'); A.allAreaApply(); });
  ok(await sj.evaluate(() => draft.items.every(i => i.areaType === 'specific' && i.areaName === 'Tower A')), 'area applied to all items at once');
  await sj.evaluate(() => { draft.items[1].areaType = 'entire'; draft.items[1].areaName = ''; });
  ok(await sj.evaluate(() => draft.items[0].areaName === 'Tower A' && draft.items[1].areaType === 'entire'), 'area still changeable per item');
  await sj.evaluate(() => A.draftSave());
  const drafts = await sj.evaluate(() => JSON.parse(localStorage.getItem('kg_drafts_' + S.me) || '[]'));
  ok(drafts.length === 1 && drafts[0].items.length === 2, 'draft saved on this device');
  await sj.evaluate(() => A.go('newreq'));
  ok((await sj.evaluate(() => document.getElementById('app').innerText)).includes('draft') , 'draft is offered on New requisition');
  await sj.evaluate(id => A.draftOpen(id), drafts[0].id);
  await sj.evaluate(() => A.submit()); await settle(sj); await wait(300);
  const no1 = 'KG/JAI/' + new Date().getFullYear() + '/001';
  const r1 = await reqId(no1);
  ok(!!r1, 'requisition 1 sent from the draft');
  ok((await sj.evaluate(() => JSON.parse(localStorage.getItem('kg_drafts_' + S.me) || '[]').length)) === 0, 'draft removed after sending');
  const pl = await line(r1, 'MS square pipe');
  ok(pl && pl.unit === 'pcs' && pl.sub_unit === '20 ft', 'pipe saved as pcs / 20 ft');

  // ---------- Duplicate warning and repeat ----------
  await sj.evaluate(id => A.repeat(id), r1);
  ok(await sj.evaluate(() => draft.items.length === 2 && draft.items[1].name === 'Cement'), 'repeat copies the old items into a new form');
  await sj.evaluate(d => { draft.deadline = d; A.submit(); }, day(4));
  ok(/Already asked for/.test(await modalText(sj)), 'duplicate warning shown for items still pending');
  await sj.evaluate(() => { A.close(); draft = null; A.go('home'); });

  // ---------- Ajay sends back; storekeeper edits items while sent back ----------
  const ajay = await login('9000000006');
  await ajay.evaluate(id => { A.sendBack(id); document.getElementById('sb').value = 'Check cement quantity'; A.doSendBack(id); }, r1); await settle(ajay);
  await reload(sj);
  await sj.evaluate(id => { A.go('req', id); A.edStart(id); tmp.edit.items.find(i => i.name === 'Cement').qty = 120; A.edSave(); }, r1); await settle(sj);
  ok(+(await line(r1, 'Cement')).qty === 120, 'storekeeper changed quantity while sent back');
  await sj.evaluate(id => { A.go('req', id); A.resubmit(id); }, r1).catch(() => {}); await settle(sj);
  ok((await q('select stage from requisitions where id=$1', [r1]))[0].stage === 'ajay_ok', 'resubmitted to Ajay');
  await reload(ajay);
  await ajay.evaluate(id => A.approve(id), r1); await settle(ajay);
  ok((await q('select stage from requisitions where id=$1', [r1]))[0].stage === 'quotes', 'Ajay approved, at quotes');

  // ---------- PM: category filter, change category, combined sheet ----------
  const pm = await login('9000000005');
  await pm.evaluate(id => A.go('req', id), r1);
  const pipeId = await pm.evaluate(id => R(id).items.find(i => i.name === 'MS square pipe').id, r1);
  await pm.evaluate(([id, iid]) => A.setCat(id, iid, 'Civil and structural'), [r1, pipeId]); await settle(pm);
  ok((await line(r1, 'MS square pipe')).extra.cat === 'Civil and structural', 'PM changed an item\'s category');
  await pm.evaluate(([id, iid]) => A.setCat(id, iid, 'Steel and reinforcement'), [r1, pipeId]); await settle(pm);
  await pm.evaluate(id => A.catF(id, 'Steel and reinforcement'), r1);
  const shown = await pm.evaluate(() => [...document.querySelectorAll('table tbody tr')].map(tr => tr.innerText.trim().split('\n')[0]));
  ok(shown.some(x => x.includes('MS square pipe')) && !shown.some(x => x.includes('Cement')), 'category filter shows only that category: ' + JSON.stringify(shown));
  await pm.evaluate(id => A.catF(id, ''), r1);
  await pm.evaluate(id => { A.comboSheet(id); }, r1);
  ok(/Combined vendor sheet/.test(await modalText(pm)), 'combined vendor sheet picker opens');
  await pm.evaluate(id => A.sheet(id, -1), r1); await wait(200);
  const sheet = await pm.evaluate(() => document.getElementById('rfqp')?.innerText || '');
  ok(sheet.includes('MS square pipe') && sheet.includes('Cement'), 'combined sheet lists both categories');
  await pm.evaluate(() => A.close());

  // ---------- Storekeeper change request at quotes; PM accepts ----------
  await reload(sj);
  await sj.evaluate(id => { A.go('req', id); A.edStart(id, true); tmp.edit.items.find(i => i.name === 'MS square pipe').qty = 40; }, r1);
  await sj.fill('#ed_why', 'Extra floor added');
  await sj.evaluate(() => A.edSave()); await settle(sj);
  let cr = await q('select status, extra from change_requests where req=$1', [r1]);
  ok(cr.length === 1 && cr[0].status === 'pending', 'change request saved: ' + JSON.stringify(cr.map(c => c.status)));
  ok(+(await line(r1, 'MS square pipe')).qty === 30, 'quantity not changed until accepted');
  await reload(pm);
  ok(await pm.evaluate(() => pendingFor(me()).some(x => x.k === 'chg')), 'PM sees the change request waiting');
  const cid = await pm.evaluate(() => S.chg[0].id);
  await pm.evaluate(c => A.chgOk(c), cid); await settle(pm);
  ok(+(await line(r1, 'MS square pipe')).qty === 40, 'accepted change applied (40 pcs)');
  ok((await q('select status from change_requests where req=$1', [r1]))[0].status === 'accepted', 'change request marked accepted');

  // ---------- Raunak rejects at someone else's step; hidden from list; deleted after 7 days ----------
  await sj.evaluate(d => { A.go('newreq'); draft.deadline = d; }, day(6));
  await fill(sj, 0, 'Binding wire', 5, 'kg', 'Steel and reinforcement');
  await sj.evaluate(() => A.submit()); await settle(sj); await wait(300);
  const r2 = (await q("select id from requisitions where number like 'KG/JAI/%/002'"))[0].id;
  const rk = await login('9000000008');
  await rk.evaluate(() => SB.rpc('set_my_pin', { p_new: '4321', p_old: null }));
  await rk.evaluate(id => A.go('req', id), r2);
  ok(await rk.evaluate(() => [...document.querySelectorAll('button')].some(b => /^Reject/.test(b.textContent.trim()))), 'Raunak sees Reject at Ajay\'s step');
  await rk.evaluate(id => { A.reject(id); document.getElementById('rj').value = 'Not needed'; A.reject2(id); document.getElementById('pin').value = '4321'; return A.doReject(id); }, r2); await settle(rk);
  let r2row = await q('select stage, rejected_at from requisitions where id=$1', [r2]);
  ok(r2row[0].stage === 'rejected' && r2row[0].rejected_at, 'Raunak rejected it with his PIN');
  await rk.evaluate(() => { filt.stage = ''; A.go('reqs'); });
  ok(!(await rk.evaluate(() => document.getElementById('app').innerText)).includes('KG/JAI/' + new Date().getFullYear() + '/002'), 'rejected hidden from the main list');
  await rk.evaluate(() => { filt.stage = 'rejected'; A.go('reqs'); });
  ok((await rk.evaluate(() => document.getElementById('app').innerText)).includes('/002'), 'rejected shown under the Rejected filter');
  await q("update requisitions set rejected_at = now() - interval '8 days' where id=$1", [r2]);
  await reload(rk); await wait(800);
  ok((await q('select count(*)::int n from requisitions where id=$1', [r2]))[0].n === 0, 'rejected requisition deleted after 7 days');
  ok((await q("select count(*)::int n from activity where what ilike 'Deleted rejected requisition%'"))[0].n >= 1, 'deletion noted in the activity log');

  // ---------- Kaveri Agro: Ravi orders directly; PM adds the vendor ----------
  const sk = await login('9000000004');
  await sk.evaluate(d => { A.go('newreq'); draft.deadline = d; }, day(3));
  await fill(sk, 0, 'Caustic soda flakes', 50, 'kg', 'Cleaning chemicals');
  await sk.evaluate(() => A.submit()); await settle(sk); await wait(300);
  const r3 = (await q("select id from requisitions where number like 'KG/KAL/%'"))[0].id;
  const ravi = await login('9000000007');
  await ravi.evaluate(id => { A.go('req', id); A.direct(id); document.getElementById('dnote').value = 'Ordered on phone'; A.doDirect(id); }, r3); await settle(ravi);
  ok((await q('select stage from requisitions where id=$1', [r3]))[0].stage === 'issue', 'Ravi marked it ordered directly');
  await reload(pm);
  await pm.evaluate(id => A.go('req', id), r3);
  const vid = (await q("select id from vendors where name='Shree Traders'"))[0].id;
  await pm.evaluate(v => { document.getElementById('dv_v').value = v; }, vid).catch(e => console.log('  form', e.message));
  await pm.evaluate(id => A.doDirectPO(id), r3); await settle(pm);
  const po = await q('select number, vendor, extra from purchase_orders where req=$1', [r3]);
  ok(po.length === 1 && po[0].vendor === vid && po[0].extra.direct, 'direct order recorded with the vendor: ' + (po[0]?.number || 'none'));
  ok((await q('select stage from requisitions where id=$1', [r3]))[0].stage === 'approved', 'requisition closed for delivery tracking');
  await reload(sk);
  ok((await sk.evaluate(() => document.getElementById('app').innerText + JSON.stringify(S.pos.map(p => p.no)))).includes('KG/KAL/'), 'Kaveri storekeeper sees the direct order');

  // ---------- Item list page: Raunak and Ajay only ----------
  ok(!(await pm.evaluate(() => canItems())), 'PM has no item list page');
  await rk.evaluate(() => A.go('items'));
  ok(await rk.evaluate(() => [...document.querySelectorAll('#itlist input')].some(i => i.value === 'MS square pipe')), 'Raunak sees the item list');
  const idx = await rk.evaluate(() => S.items.findIndex(x => x.name === 'Cement'));
  await rk.evaluate(i => A.itemSet(i, 'brand', 'UltraTech'), idx); await settle(rk);
  ok((await q("select brand from items where name='Cement'"))[0].brand === 'UltraTech', 'Raunak edited an item brand');
  ok((await q("select count(*)::int n from activity where what like 'Item list: Cement brand%'"))[0].n === 1, 'item edit is in the activity log');
  await sj.evaluate(() => { const x = S.items.find(y => y.name === 'Cement'); x.brand = 'Hacked'; save(); }); await settle(sj).catch(() => {}); await wait(300);
  ok((await q("select brand from items where name='Cement'"))[0].brand === 'UltraTech', 'storekeeper cannot edit the item list');

  await browser.close(); await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
