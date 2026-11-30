const express = require('express');
const cors = require('cors');
const db = require('./db');

const app = express();
app.use(cors());
app.use(express.json());

const RM_STEPS = ['gate','weight','sampling','testentry','disposition','issue'];
const PO_STEPS = ['release','charge','react','workup','distill','unload','goods','completion'];

function log(record_type, record_id, action, detail, actor_id) {
  db.prepare(`INSERT INTO audit_events (record_type, record_id, action, detail, actor_id) VALUES (?,?,?,?,?)`)
    .run(record_type, record_id, action, detail || null, actor_id || null);
}

function getLotRow(lotId) {
  return db.prepare(`SELECT l.*, m.name AS material_name, v.name AS vendor_name
                      FROM lots l LEFT JOIN materials m ON m.id=l.material_id
                      LEFT JOIN vendors v ON v.id=l.vendor_id WHERE l.lot_id=?`).get(lotId);
}
function getPORow(poId) {
  return db.prepare(`SELECT * FROM process_orders WHERE process_order_id=?`).get(poId);
}

// ---------- Auth ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const user = db.prepare(`SELECT id, username, persona, name, title FROM users WHERE username=? AND password_hash=?`)
    .get(username, password);
  if (!user) return res.status(401).json({ error: 'Incorrect username or password.' });
  log('user', username, 'Signed in', `${user.name} signed in as ${user.title}.`, user.id);
  res.json(user);
});

// ---------- Lots ----------
app.get('/api/lots', (req, res) => {
  const rows = db.prepare(`SELECT l.*, m.name AS material_name, v.name AS vendor_name
                            FROM lots l LEFT JOIN materials m ON m.id=l.material_id
                            LEFT JOIN vendors v ON v.id=l.vendor_id ORDER BY l.id`).all();
  res.json(rows.map(r => ({ ...r, current_step: RM_STEPS[r.step_index] || 'complete' })));
});

app.get('/api/lots/:lotId', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const tr = db.prepare(`SELECT * FROM test_requests WHERE source_id=? AND source_type='rm_lot'`).get(lot.lot_id);
  res.json({ ...lot, current_step: RM_STEPS[lot.step_index] || 'complete', test_request: tr || null });
});

// One endpoint per step, mirroring the prototype's own step order/logic.
app.post('/api/lots/:lotId/confirm-gate', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const mrr = 'MRR-' + Math.floor(1000 + Math.random() * 9000);
  db.prepare(`UPDATE lots SET status='Quarantined', mrr_number=?, step_index=1, updated_at=datetime('now') WHERE id=?`).run(mrr, lot.id);
  const trId = 'TR-' + Math.floor(100 + Math.random() * 900);
  db.prepare(`INSERT INTO test_requests (test_request_id, source_type, source_id, trigger_reason, status) VALUES (?,?,?,?,?)`)
    .run(trId, 'rm_lot', lot.lot_id, 'initial_receipt', 'open');
  log('lot', lot.lot_id, 'Gate Receipt confirmed', `${mrr} — Lot -> Quarantined. ${trId} auto-created.`, req.body?.actor_id);
  res.json({ ok: true, mrr_number: mrr });
});

app.post('/api/lots/:lotId/confirm-weight', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const wv = db.prepare(`INSERT INTO weight_verifications (lot_id, verified_by, checked_by, all_within_tolerance) VALUES (?,?,?,1)`)
    .run(lot.id, req.body?.actor_id || null, null).lastInsertRowid;
  db.prepare(`UPDATE lots SET step_index=2, updated_at=datetime('now') WHERE id=?`).run(lot.id);
  log('lot', lot.lot_id, 'Weight Verification confirmed', 'All containers within tolerance.', req.body?.actor_id);
  res.json({ ok: true, weight_verification_id: wv });
});

app.post('/api/lots/:lotId/confirm-sampling', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const ar = 'AR-' + Math.floor(4000 + Math.random() * 900);
  const tr = db.prepare(`SELECT * FROM test_requests WHERE source_id=? AND source_type='rm_lot'`).get(lot.lot_id);
  db.prepare(`UPDATE test_requests SET ar_number=?, status='sampling' WHERE id=?`).run(ar, tr.id);
  db.prepare(`INSERT INTO sampling_events (test_request_id, ar_number, sampled_by) VALUES (?,?,?)`).run(tr.id, ar, req.body?.actor_id || null);
  db.prepare(`UPDATE lots SET status='Sampled', step_index=3, updated_at=datetime('now') WHERE id=?`).run(lot.id);
  log('lot', lot.lot_id, 'SamplingEvent confirmed', `${ar} — SAMPLE_DRAW posted. Lot -> Sampled.`, req.body?.actor_id);
  res.json({ ok: true, ar_number: ar });
});

app.post('/api/lots/:lotId/confirm-testentry', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const tr = db.prepare(`SELECT * FROM test_requests WHERE source_id=? AND source_type='rm_lot'`).get(lot.lot_id);
  const resId = db.prepare(`INSERT INTO test_results (test_request_id, ar_number, overall_result, qc_reviewed_by) VALUES (?,?,?,?)`)
    .run(tr.id, tr.ar_number, 'complies', req.body?.actor_id || null).lastInsertRowid;
  for (const c of ['Assay (HPLC)', 'Related Substances', 'Water Content (KF)']) {
    db.prepare(`INSERT INTO test_result_lines (test_result_id, characteristic, result_value, within_spec) VALUES (?,?,?,1)`)
      .run(resId, c, 'within spec');
  }
  db.prepare(`UPDATE test_requests SET status='tested' WHERE id=?`).run(tr.id);
  db.prepare(`UPDATE lots SET status='UnderTest', step_index=4, updated_at=datetime('now') WHERE id=?`).run(lot.id);
  log('lot', lot.lot_id, 'Package QC review confirmed', 'All characteristics within spec. Lot -> Under test.', req.body?.actor_id);
  res.json({ ok: true });
});

app.post('/api/lots/:lotId/disposition', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  const { decision } = req.body || {}; // 'approved' | 'rejected'
  const tr = db.prepare(`SELECT * FROM test_requests WHERE source_id=? AND source_type='rm_lot'`).get(lot.lot_id);
  if (decision === 'approved') {
    const coa = 'COA-' + lot.lot_id;
    db.prepare(`UPDATE test_requests SET status='disposed', disposition='approved', qa_disposed_by=?, coa_number=? WHERE id=?`)
      .run(req.body?.actor_id || null, coa, tr.id);
    db.prepare(`UPDATE lots SET status='Approved', step_index=5, updated_at=datetime('now') WHERE id=?`).run(lot.id);
    db.prepare(`INSERT INTO material_document_items (movement_type, lot_id, qty, reference_type, reference_id) VALUES ('STATUS_RELEASE',?,?,'test_request',?)`)
      .run(lot.id, lot.qty_on_hand, tr.test_request_id);
    log('lot', lot.lot_id, 'QA Disposition — Approved', `${coa} generated. STATUS_RELEASE posted.`, req.body?.actor_id);
    return res.json({ ok: true, coa_number: coa });
  }
  db.prepare(`UPDATE test_requests SET status='disposed', disposition='rejected', disposition_remarks=?, qa_disposed_by=? WHERE id=?`)
    .run(req.body?.remarks || 'Rejected', req.body?.actor_id || null, tr.id);
  db.prepare(`UPDATE lots SET status='Rejected', step_index=6, updated_at=datetime('now') WHERE id=?`).run(lot.id);
  db.prepare(`INSERT INTO material_document_items (movement_type, lot_id, qty, reference_type, reference_id) VALUES ('STATUS_REJECT',?,?,'test_request',?)`)
    .run(lot.id, lot.qty_on_hand, tr.test_request_id);
  log('lot', lot.lot_id, 'QA Disposition — Rejected', 'STATUS_REJECT posted.', req.body?.actor_id);
  res.json({ ok: true });
});

app.post('/api/lots/:lotId/confirm-issue', (req, res) => {
  const lot = getLotRow(req.params.lotId);
  if (!lot) return res.status(404).json({ error: 'Lot not found' });
  db.prepare(`UPDATE lots SET status='Issued', step_index=6, qty_on_hand=0, updated_at=datetime('now') WHERE id=?`).run(lot.id);
  db.prepare(`INSERT INTO material_document_items (movement_type, lot_id, qty) VALUES ('ISSUE_TO_PROD',?,?)`).run(lot.id, lot.qty_on_hand);
  log('lot', lot.lot_id, 'Issue to Production', 'ISSUE_TO_PROD posted. Lot -> Issued.', req.body?.actor_id);
  res.json({ ok: true });
});

// ---------- Process Orders ----------
app.get('/api/process-orders', (req, res) => {
  const rows = db.prepare(`SELECT * FROM process_orders ORDER BY id`).all();
  res.json(rows.map(r => ({ ...r, current_step: PO_STEPS[r.step_index] || 'complete' })));
});

app.get('/api/process-orders/:poId', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  const stages = db.prepare(`SELECT * FROM process_order_stages WHERE process_order_id=? ORDER BY sequence`).all(po.id);
  res.json({ ...po, current_step: PO_STEPS[po.step_index] || 'complete', stages });
});

app.post('/api/process-orders/:poId/release', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  db.prepare(`UPDATE process_orders SET status='released', step_index=1, released_by=? WHERE id=?`).run(req.body?.actor_id || null, po.id);
  log('process_order', po.process_order_id, 'Process Order released', 'Components reserved.', req.body?.actor_id);
  res.json({ ok: true });
});

app.post('/api/process-orders/:poId/clearance', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  const stage = db.prepare(`SELECT * FROM process_order_stages WHERE process_order_id=? AND sequence=?`).get(po.id, po.step_index);
  const ccId = 'CC-' + Math.floor(1000 + Math.random() * 9000);
  const cc = db.prepare(`INSERT INTO clearance_checks (clearance_check_id, target_type, target_id, overall_result, performed_by) VALUES (?,?,?,'pass',?)`)
    .run(ccId, stage.clearance_target_type, stage.clearance_target_id, req.body?.actor_id || null).lastInsertRowid;
  db.prepare(`UPDATE process_order_stages SET clearance_check_id=? WHERE id=?`).run(cc, stage.id);
  log('process_order', po.process_order_id, 'ClearanceCheck recorded', `${ccId} on ${stage.clearance_target_id} for ${stage.name}.`, req.body?.actor_id);
  res.json({ ok: true, clearance_check_id: ccId });
});

app.post('/api/process-orders/:poId/complete-stage', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  const stage = db.prepare(`SELECT * FROM process_order_stages WHERE process_order_id=? AND sequence=?`).get(po.id, po.step_index);
  db.prepare(`UPDATE process_order_stages SET status='complete', completed_at=datetime('now'), completed_by=? WHERE id=?`)
    .run(req.body?.actor_id || null, stage.id);
  log('process_order', po.process_order_id, 'Stage completed', `${stage.name} completed.`, req.body?.actor_id);
  if (stage.in_process_qc_required) {
    const trId = 'TR-' + Math.floor(100 + Math.random() * 900);
    const tr = db.prepare(`INSERT INTO test_requests (test_request_id, source_type, source_id, trigger_reason, status, stage_reference) VALUES (?,?,?,?,?,?)`)
      .run(trId, 'in_process', String(stage.id), 'in_process_check', 'open', String(stage.sequence)).lastInsertRowid;
    db.prepare(`UPDATE process_order_stages SET status='on_hold', test_request_id=? WHERE id=?`).run(tr, stage.id);
    log('process_order', po.process_order_id, 'In-process TestRequest spawned', `${trId} — ${stage.name} on_hold pending disposition.`, req.body?.actor_id);
    return res.json({ ok: true, held: true, test_request_id: trId });
  }
  db.prepare(`UPDATE process_orders SET step_index=step_index+1 WHERE id=?`).run(po.id);
  res.json({ ok: true, held: false });
});

app.post('/api/process-orders/:poId/in-process-disposition', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  const { decision } = req.body || {};
  const stage = db.prepare(`SELECT * FROM process_order_stages WHERE process_order_id=? AND status='on_hold'`).get(po.id);
  if (!stage) return res.status(400).json({ error: 'No stage on hold' });
  db.prepare(`UPDATE test_requests SET status='disposed', disposition=?, qa_disposed_by=? WHERE id=?`)
    .run(decision, req.body?.actor_id || null, stage.test_request_id);
  if (decision === 'approved') {
    db.prepare(`UPDATE process_order_stages SET status='complete' WHERE id=?`).run(stage.id);
    db.prepare(`UPDATE process_orders SET step_index=step_index+1 WHERE id=?`).run(po.id);
    log('process_order', po.process_order_id, 'QA Disposition — Approved (in-process)', `${stage.name} stage unblocked.`, req.body?.actor_id);
  } else {
    log('process_order', po.process_order_id, 'QA Disposition — Rejected (in-process)', `${stage.name} remains on hold.`, req.body?.actor_id);
  }
  res.json({ ok: true });
});

app.post('/api/process-orders/:poId/goods-issue', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  db.prepare(`UPDATE process_order_components SET actual_qty=standard_qty, issued_at=datetime('now'), issued_by=? WHERE process_order_id=?`)
    .run(req.body?.actor_id || null, po.id);
  db.prepare(`UPDATE process_orders SET step_index=step_index+1 WHERE id=?`).run(po.id);
  log('process_order', po.process_order_id, 'Goods Issue confirmed', 'Component reservations resolved into actual lot issues.', req.body?.actor_id);
  res.json({ ok: true });
});

app.post('/api/process-orders/:poId/complete', (req, res) => {
  const po = getPORow(req.params.poId);
  if (!po) return res.status(404).json({ error: 'Process Order not found' });
  const yieldKg = req.body?.actual_good_yield ?? 204.6;
  const scrap = req.body?.scrap_qty ?? 5.4;
  db.prepare(`UPDATE process_orders SET status='complete', step_index=step_index+1, actual_good_yield=?, scrap_qty=?, closed_by=? WHERE id=?`)
    .run(yieldKg, scrap, req.body?.actor_id || null, po.id);
  db.prepare(`INSERT INTO material_document_items (movement_type, qty, reference_type, reference_id) VALUES ('GR_PROD',?,'process_order',?)`)
    .run(yieldKg, po.process_order_id);
  log('process_order', po.process_order_id, 'Process Order closed', `Yield ${yieldKg}kg / scrap ${scrap}kg. Finished-good lot created.`, req.body?.actor_id);
  res.json({ ok: true });
});

// ---------- Audit ----------
app.get('/api/audit', (req, res) => {
  const rows = db.prepare(`SELECT a.*, u.name AS actor_name FROM audit_events a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 200`).all();
  res.json(rows);
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'nt-lean-demo' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`NT_LEAN_DEMO API listening on :${PORT}`));
