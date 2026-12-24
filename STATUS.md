# Website status

## v1.0-live, 26 Nov 2026 (restore point: commit 4d01f17)

What works on the live website (kailashrequisition.vercel.app, Supabase Mumbai):
- Logins with mobile number and password; Raunak adds people and resets passwords in Settings.
- Requisitions for Jaigaon, Matigara, Talma and Kaveri Agro, with deadlines and urgent nudges.
- Approval flows: real estate Ajay -> quotes -> Raunak -> PO; Kaveri Agro Ravi -> Ajay -> quotes -> Raunak -> PO.
  Send back for clarification, reject with a 4-digit PIN, delegation while travelling.
- Ravi sees only Kaveri Agro (unless approvals are handed to him). Storekeepers see only their site, no rates.
- Vendor quotes and comparison; PO numbers like KG/KAL/PO/...; billing company per site, chosen per PO.
- Receipts, partial delivery, PO close requests, quantity changes (<=10% PM, >10% trio), stock for Kaveri Agro.
- AI (Claude Haiku, Sonnet for unclear files): reading slip photos, vendor quotes and price lists;
  proper market names for new items before sending.
- One-screen dashboard for Raunak, Ajay and Ravi: overdue, urgent, waiting, waiting on others.
- Billing companies set for MAT (AKA Ventures), JAI (Ajay Agarwal, Saroj Devi Mittal), KAL (Kaveri Agro LLP).

Update, 3 Dec 2026 (no database change; restore point before it: commit bcbb98d):
- Requisitions page, "Combined by project" for Raunak, Ajay, Ravi and the procurement manager:
  one box per category with every open requisition of the chosen project (items are not merged on screen).
- One vendor sheet per category for all requisitions of the project waiting for quotes; the same item is put on one line.
- One quote for that combined sheet; the rate is saved in each requisition for its own quantity.
- Edit items for Raunak and the procurement manager at any open stage (names, categories, quantities, units, add, remove);
  only quantities once quotes are final. Category changes are blocked once rates are quoted under the old category.

Update, 3 Dec 2026 evening (no database change; restore point before it: commit a23bb46):
- A quoted category can go to Raunak on its own. The PM's button becomes "Send Civil ... to Raunak" when other categories have no quote yet.
  Raunak confirms vendors for that category ("Confirm vendors for ..."), and the PM issues its PO ("Issue PO for ..."), while the requisition stays
  with the PM for the other categories. When the last categories are quoted, the normal flow (Raunak confirms, PM issues POs) closes it.
- Items that already have a PO cannot be edited; quantity changes go through the PO.

Weekly update, 12 Dec 2026 (database: run weekly-update-2026-12-12.sql = migrations 004 + 005 first; restore point before it: commit 09ebda3):
- Combined approval per category per project for Raunak, and one combined PO per vendor for all those requisitions.
- Site purchases: storekeeper records items bought at the site (up to Rs 10,000, bill photo); Ajay approves (Ravi first for Kaveri Agro); then stock and Tally queue.
- Items no vendor quoted: Raunak can use the last order rate or order without a quote; the PM can order at the last order rate without approval,
  or ask Raunak to approve an order without a quote. Vendor quotes may cover only some items.
- Very urgent single item: PM ticks it in the combined view and sends just that item to Raunak; its PO is issued on its own.
- PM can still add quotes after Raunak lets the PM decide. POs close by themselves when everything is received.
- A PO issued without rates (ordered directly) stays open after delivery until the procurement manager adds the rates; then the PO and the requisition close.
- Date filter and sort on Requisitions, Purchase orders, Site purchases, Activity log, WhatsApp outbox and Reports.

Weekly update, 24 Dec 2026 (database: run catch-up-2026-12-24.sql first; it holds migrations 003 to 006; restore point before it: commit 89c7dba):
- Requisitions hide items that are ordered and fully received; "Show received items" brings them back.
- Vendor quotes: brand and remark for every item, with "Same brand for all items". Remarks also when adding rates after delivery.
- The PM can recommend one vendor for all items of a category when that vendor quoted only some; Raunak approves, rates come after delivery.
- Spot purchase: our own person buys from the market. No approval up to Rs 10,000 expected; above that Raunak first. If the actual cost
  passes the limit without prior approval, Raunak must approve before it closes. The PM enters shop and rates afterwards.
- Ravi can raise requisitions (straight to Ajay) and add vendor quotes, Kaveri Agro only.
- More material than ordered waits for Ajay (Ravi first for Kaveri Agro). Material without a PO: storekeeper, then PM, then Raunak or Ajay (Ravi only for Kaveri Agro).
- Item rate history page for the office team, with Excel download.

Not on yet: WhatsApp messages (AiSensy) and WhatsApp OTP login, PO PDF download, Tally sync,
Talma billing company, storekeeper logins for Jaigaon and Talma.

To roll back: in Vercel, Deployments, find the deployment of commit 4d01f17 and choose "Promote to Production",
or ask Claude to restore v1.0-live.

