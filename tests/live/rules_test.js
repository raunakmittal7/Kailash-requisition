// Test: the database rules on their own, without the website. Every role tries what it may and may not do.
// Run on a freshly reset database (reset.sh, then 002 to 006). Each attempt is rolled back.
const { Pool } = require('pg');
const db = new Pool({ host: '/var/tmp/kgpg', port: 5433, user: 'postgres', database: process.env.DB || 'kgt' });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const q = async (sql, a) => (await db.query(sql, a)).rows;

(async () => {
  const P = Object.fromEntries((await q("select id, mobile from people")).map(p => [p.mobile, p.id]));
  const who = { store: P['9000000001'], storeKAL: P['9000000004'], pm: P['9000000005'], ajay: P['9000000006'], ravi: P['9000000007'], raunak: P['9000000008'] };
  // Runs statements as one person, then rolls back. Gives 'ok' or the error text; the last statement must touch a row.
  const as = async (role, ...stmts) => {
    const c = await db.connect();
    try {
      await c.query('begin'); let n = 0, rows;
      for (const s of stmts) {
        const [r, sql, args] = s.length === 3 ? s : [role, ...s];
        await c.query('reset role'); await c.query("select set_config('request.jwt.claims', $1, true)", [r === 'db' ? '' : JSON.stringify({ sub: who[r], role: 'authenticated' })]);
        if (r !== 'db') await c.query('set local role authenticated');
        const x = await c.query(sql, args || []); n = x.rowCount; rows = x.rows;
      }
      as.rows = rows; return n ? 'ok' : 'no rows';
    } catch (e) { return e.message; } finally { await c.query('rollback'); c.release(); }
  };
  const yes = async (m, ...a) => { const r = await as(...a); ok(r === 'ok', m + (r === 'ok' ? '' : ': ' + r)); };
  const no = async (m, re, ...a) => { const r = await as(...a); ok(r !== 'ok' && re.test(r), `${m} (${r})`); };

  // one requisition, item, vendor, PO and PO line per site
  const v = (await q("insert into vendors(name) values ('Alpha Traders') returning id"))[0].id;
  const mk = async (site, store) => {
    const r = (await q("insert into requisitions(number, site, stage, raised_by, deadline) values ('x', $1, 'approved', $2, current_date) returning id", [site, store]))[0].id;
    const l = (await q("insert into req_lines(req, name, qty, unit, category) select $1, 'Cement', 10, 'bags', (select id from categories limit 1) returning id", [r]))[0].id;
    const p = (await q("insert into purchase_orders(number, req, vendor, award_by, status) values ('x', $1, $2, 'pm', 'open') returning id", [r, v]))[0].id;
    const pl = (await q("insert into po_lines(po, line, qty, rate, gst_pct, extra) values ($1, $2, 10, 100, 18, '{\"rmk\":\"secret remark\",\"idx\":0}') returning id", [p, l]))[0].id;
    return { r, l, p, pl };
  };
  const J = await mk('JAI', who.store), K = await mk('KAL', who.storeKAL);
  const E = (o = {}) => { const e = { id: 'e1', line: 0, qty: 2, at: 1, by: 'x', challan: '', why: 'Full box', stage: 'ajay_ok', ...o }; Object.keys(e).forEach(k => e[k] === undefined && delete e[k]); return e; };
  const setE = (po, list, r) => [...(r ? [r] : []), "select app_update('purchase_orders', $1, '{}', $2)", [JSON.stringify({ id: po }), JSON.stringify({ extra: list })]];
  const seed = (po, list) => ['db', "update purchase_orders set extra = extra || $2 where id = $1", [po, JSON.stringify({ extra: list })]];

  // ---- A, B, C: extra quantities
  await yes('storekeeper records an extra at the first approval', 'store', setE(J.p, [E()]));
  await no('A: an extra with no stage is refused', /approved first/, 'store', setE(J.p, [E({ stage: undefined })]));
  await no('A: a stage of null is refused', /approved first/, 'store', setE(J.p, [E({ stage: null })]));
  await no('an extra that starts approved is refused', /approved first/, 'store', setE(J.p, [E({ stage: 'approved' })]));
  await no('Kaveri Agro extra cannot skip Ravi', /approved first/, 'storeKAL', setE(K.p, [E()]));
  await no('C: an extra without an id is refused', /own id/, 'store', setE(J.p, [E({ id: undefined })]));
  await no('C: two extras with the same id are refused', /own id/, 'store', setE(J.p, [E(), E({ qty: 5 })]));
  await no('an extra of zero or less is refused', /more than zero/, 'store', setE(J.p, [E({ qty: -2 })]));
  await no('an extra without a quantity is refused', /not complete/, 'store', setE(J.p, [E({ qty: undefined })]));
  await no('a new extra cannot carry an approval name', /already carry/, 'store', setE(J.p, [E({ okBy: 'ajay' })]));
  const insPO = list => ["insert into purchase_orders(number, req, vendor, award_by, status, extra) values ('x', $1, $2, 'pm', 'open', $3)", [J.r, v, JSON.stringify({ extra: list })]];
  await no('B: a new PO cannot arrive with an approved extra', /approved first/, 'pm', insPO([E({ stage: 'approved' })]));
  await no('B: nor with an extra that has no stage', /approved first/, 'pm', insPO([E({ stage: undefined })]));
  await yes('a normal new PO still saves', 'pm', ["insert into purchase_orders(number, req, vendor, award_by, status) values ('x', $1, $2, 'pm', 'open')", [J.r, v]]);
  for (const r of ['store', 'pm', 'raunak']) await no(`${r} cannot approve an extra`, /cannot approve/, r, seed(J.p, [E()]), setE(J.p, [E({ stage: 'approved', okBy: 'x', okAt: 2 })], r));
  await yes('Ajay approves an extra', 'ajay', seed(J.p, [E()]), setE(J.p, [E({ stage: 'approved', okBy: 'x', okAt: 2 })], 'ajay'));
  await yes('Ajay declines an extra with a note', 'ajay', seed(J.p, [E()]), setE(J.p, [E({ stage: 'declined', note: 'no' })], 'ajay'));
  await no('C: Ajay cannot change the reason while approving', /cannot be changed/, 'ajay', seed(J.p, [E()]), setE(J.p, [E({ stage: 'approved', why: 'other' })], 'ajay'));
  for (const [k, x] of Object.entries({ why: 'other', challan: 'Z', at: 9, note: 'n', qty: 3, line: 1, by: 'y', foo: 1 }))
    await no(`C: "${k}" of a saved extra cannot be changed`, /cannot be changed/, 'store', seed(J.p, [E()]), setE(J.p, [E({ [k]: x })], 'store'));
  await no('an extra cannot be removed', /cannot be removed/, 'store', seed(J.p, [E()]), setE(J.p, [], 'store'));
  await yes('Ravi passes a Kaveri Agro extra to Ajay', 'ravi', seed(K.p, [E({ stage: 'ravi_ok' })]), setE(K.p, [E()], 'ravi'));
  await no('Ravi cannot approve past Ajay', /cannot approve/, 'ravi', seed(K.p, [E({ stage: 'ravi_ok' })]), setE(K.p, [E({ stage: 'approved' })], 'ravi'));
  const rc = (l, n, r = 'store') => [r, 'insert into receipts(po_line, qty, received_by) values ($1, $2, $3)', [l, n, who[r]]];
  await yes('a receipt up to the PO quantity saves', 'store', rc(J.pl, 4), rc(J.pl, 6));
  await no('a receipt above the PO quantity is refused', /approved first/, 'store', rc(J.pl, 8), rc(J.pl, 3));

  // ---- D: Ravi's requisitions
  const req = (site, stage) => ["insert into requisitions(number, site, stage, raised_by, deadline) values ('x', $1, $2, auth.uid(), current_date)", [site, stage]];
  await yes('D: Ravi raises for Kaveri Agro, straight to Ajay', 'ravi', req('KAL', 'ajay_ok'));
  await no('D: Ravi cannot raise one at Ravi\'s own approval step', /straight to Ajay/, 'ravi', req('KAL', 'ravi_ok'));
  await no('Ravi cannot raise for Jaigaon', /Kaveri Agro only/, 'ravi', req('JAI', 'ajay_ok'));
  await yes('Kaveri Agro storekeeper still starts with Ravi', 'storeKAL', req('KAL', 'ravi_ok'));
  await no('Kaveri Agro storekeeper cannot skip Ravi', /must start/, 'storeKAL', req('KAL', 'ajay_ok'));
  await yes('Jaigaon storekeeper still starts with Ajay', 'store', req('JAI', 'ajay_ok'));

  // ---- E, F: material without a PO
  const X = { items: [{ name: 'Brush', qty: 5, unit: 'pcs' }], remarks: [], challan: 'DC-1', why: '', date: '2026-12-24' };
  const id = { J: '00000000-0000-4000-8000-000000000001', K: '00000000-0000-4000-8000-000000000002' };
  const ins = (s, extra = X, more = '') => [s === 'K' ? 'storeKAL' : 'store', `insert into no_po_receipts(id, number, site, created_by, vendor_name, stage, extra) values ($1, 'x', $2, auth.uid(), 'Unknown', 'pm', $3)`, [id[s], s === 'K' ? 'KAL' : 'JAI', JSON.stringify(extra)]];
  const up = (r, s, set, ex = {}) => [r, "select app_update('no_po_receipts', $1, $2, $3)", [JSON.stringify({ id: id[s] }), JSON.stringify(set), JSON.stringify(ex)]];
  const send = (s, to) => up('pm', s, { stage: 'auth', auth_role: to }, { pmNote: 'please check' });
  await yes('F: storekeeper records it', 'store', ins('J'));
  await no('a new record cannot carry an approval', /already carry/, 'store', ins('J', { ...X, okBy: 'ajay' }));
  await yes('F: manager assigns Ajay', 'pm', ins('J'), send('J', 'ajay'));
  await yes('F: manager assigns Raunak', 'pm', ins('J'), send('J', 'raunak'));
  await yes('F: manager assigns Ravi for Kaveri Agro', 'pm', ins('K'), send('K', 'ravi'));
  await no('F: manager cannot assign Ravi for Jaigaon', /only Kaveri Agro/, 'pm', ins('J'), send('J', 'ravi'));
  for (const r of ['ajay', 'raunak', 'store']) await no(`F: ${r} cannot do the manager's step`, /Only the procurement manager/, r, ins('J'), up(r, 'J', { stage: 'auth', auth_role: 'ajay' }));
  const acc = r => [r, { stage: 'accepted' }, { okBy: 'x', okAt: 1 }];
  for (const [s, to] of [['J', 'ajay'], ['J', 'raunak'], ['K', 'ajay'], ['K', 'raunak'], ['K', 'ravi']]) {
    for (const r of ['store', 'storeKAL', 'pm', 'ajay', 'ravi', 'raunak']) {
      const [, set, ex] = acc(r), run = [r, ins(s), send(s, to), up(r, s, set, ex)], site = s === 'K' ? 'Kaveri Agro' : 'Jaigaon';
      if (r === to) await yes(`F: ${site}, sent to ${to}: ${r} accepts`, ...run); else await no(`F: ${site}, sent to ${to}: ${r} cannot accept`, /cannot move|not allowed/i, ...run);
    }
    await yes(`F: ${to} declines with a reason`, to, ins(s), send(s, to), up(to, s, { stage: 'declined' }, { remarks: [{ text: 'no' }] }));
  }
  const today = "insert into delegations(from_role, to_person, starts, ends, active) values ('ajay', $1, current_date, current_date, true)";
  await yes('F: Raunak accepts for Ajay while Ajay has handed over', 'raunak', ['db', today, [who.raunak]], ins('J'), send('J', 'ajay'), up('raunak', 'J', { stage: 'accepted' }, { okBy: 'x', okAt: 1 }));
  const done = ['J', 'ajay'];
  for (const [m, set, ex] of [['stage', { stage: 'pm' }, {}], ['items', {}, { items: [] }], ['challan', {}, { challan: 'ZZ' }], ['photo', { photo_path: 'JAI/photos/z.jpg' }, {}], ['sender', { vendor_name: 'Other' }, {}], ['tally', { tally_synced: true }, {}]])
    await no(`F: storekeeper cannot change the ${m} of an accepted record`, /cannot|Only/, 'store', ins('J'), send(...done), up('ajay', 'J', { stage: 'accepted' }, { okBy: 'x', okAt: 1 }), up('store', 'J', set, ex));
  for (const ex of [{ items: [] }, { challan: 'ZZ' }, { why: 'x' }, { date: '2020-01-01' }, { remarks: [1] }, { okBy: 'x' }, { foo: 1 }])
    await no(`E: manager cannot change "${Object.keys(ex)[0]}" while sending it on`, /cannot be changed/, 'pm', ins('J'), up('pm', 'J', { stage: 'auth', auth_role: 'ajay' }, ex));
  await no('E: manager cannot change the note after sending', /cannot be changed/, 'pm', ins('J'), send('J', 'ajay'), up('pm', 'J', {}, { pmNote: 'other' }));
  await yes('storekeeper can still add the photo before it is sent on', 'store', ins('J'), up('store', 'J', { photo_path: 'JAI/photos/a.jpg' }));

  // ---- G: what a storekeeper can read
  const see = async (r, sql, a) => { await as(r, [sql, a || []]); return as.rows || []; };
  await q("insert into activity(who, what, req) values ($1, 'Added rates: Cement ₹395 + GST 18%', $2), ($1, 'Issued purchase order', $2)", [who.pm, J.r]);
  await q("insert into quotes(req, vendor, gst_pct, extra) values ($1, $2, 18, '{\"notes\":{\"a\":\"secret\"}}')", [J.r, v]);
  const view = await see('store', 'select * from store_po_lines');
  ok(view.length === 1 && !/secret/.test(JSON.stringify(view)) && !('rate' in view[0]), 'G: storekeeper sees own PO lines without rate or remark');
  ok((await see('store', 'select 1 from po_lines')).length === 0, 'G: storekeeper reads nothing from the PO lines table itself');
  ok((await see('store', 'select 1 from quotes')).length === 0, 'G: storekeeper reads no quotes');
  let act = (await see('store', 'select what from activity')).map(a => a.what);
  ok(act.includes('Issued purchase order') && !act.some(a => /₹/.test(a)), 'G: storekeeper gets the history without amounts');
  act = (await see('pm', 'select what from activity')).map(a => a.what); ok(act.some(a => /₹395/.test(a)), 'G: the office still sees amounts in the history');

  // ---- H: Ravi and vendors
  const nv = ["insert into vendors(name) values ('Ravi Vendor')"], open = ['db', "update requisitions set stage = 'quotes' where id = $1", [K.r]];
  await no('H: Ravi cannot add a vendor when no Kaveri Agro quote is due', /row-level security/, 'ravi', nv);
  await yes('H: Ravi can add a vendor while a Kaveri Agro requisition waits for quotes', 'ravi', open, ['ravi', nv[0], []]);
  await no('H: Ravi cannot change a vendor', /no rows/, 'ravi', open, ['ravi', "update vendors set name = 'Z' where id = $1", [v]]);
  await no('H: Ravi cannot delete a vendor', /no rows/, 'ravi', open, ['ravi', 'delete from vendors where id = $1', [v]]);

  await db.end();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
