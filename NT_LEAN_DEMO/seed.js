// Seeds the same demo state the lean prototype ships with, so the API and
// the static prototype tell the same story: one fresh RM lot mid-flow, one
// already-issued historical lot, one lot waiting on QC, and one Process
// Order about to be released.
const db = require('./db');

const reset = process.argv.includes('--reset');
if (reset) {
  const tables = [
    'audit_events','material_document_items','process_order_parameters',
    'process_order_components','process_order_stages','clearance_checks',
    'process_orders','boms','test_result_lines','test_results','samples',
    'sampling_events','test_requests','container_weight_checks',
    'weight_verifications','lots','spec_characteristic_limits','specs',
    'vendors','materials','users'
  ];
  for (const t of tables) db.prepare(`DELETE FROM ${t}`).run();
}

const already = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (already > 0 && !reset) {
  console.log('Database already seeded — pass --reset to wipe and reseed.');
  process.exit(0);
}

const insertUser = db.prepare(`INSERT INTO users (username, password_hash, persona, name, title) VALUES (?,?,?,?,?)`);
// Demo-only: plain-text "hash" (just the password) — NOT how the real app stores credentials.
const users = [
  ['warehouse', 'warehouse123', 'warehouse', 'W. Sharma', 'Warehouse Officer'],
  ['qc', 'qc123', 'qc', 'R. Iyer', 'QC Analyst'],
  ['qa', 'qa123', 'qa', 'P. Desai', 'QA Reviewer'],
  ['production', 'prod123', 'production', 'K. Menon', 'Production Planner'],
];
const userIds = {};
for (const u of users) {
  const info = insertUser.run(...u);
  userIds[u[0]] = info.lastInsertRowid;
}

const insertMaterial = db.prepare(`INSERT INTO materials (material_id, name, material_type, uom, status) VALUES (?,?,?,?,'Active')`);
const matBrv = insertMaterial.run('MAT-0081', 'Brivaracetam (API grade)', 'raw_material', 'kg').lastInsertRowid;
const matMeoh = insertMaterial.run('MAT-0079', 'Methanol (reagent grade)', 'raw_material', 'L').lastInsertRowid;
const matNaoh = insertMaterial.run('MAT-0083', 'Sodium Hydroxide Pellets', 'raw_material', 'kg').lastInsertRowid;
const matFg = insertMaterial.run('MAT-FG01', 'Brivaracetam (Finished)', 'finished_good', 'kg').lastInsertRowid;

const insertVendor = db.prepare(`INSERT INTO vendors (vendor_id, name, status) VALUES (?,?,'Active')`);
const venSolara = insertVendor.run('VEN-0011', 'Solara Chem Pvt Ltd').lastInsertRowid;
const venVantage = insertVendor.run('VEN-0022', 'Vantage Solvents').lastInsertRowid;
const venCrestline = insertVendor.run('VEN-0033', 'Crestline Chemicals').lastInsertRowid;

const insertSpec = db.prepare(`INSERT INTO specs (spec_id, material_id, version, status) VALUES (?,?,?,'active')`);
const specBrv = insertSpec.run('SPEC-BRV-01', matBrv, '1.0').lastInsertRowid;
db.prepare(`INSERT INTO spec_characteristic_limits (spec_id, name, lower_limit, upper_limit, uom) VALUES (?,?,?,?,?)`)
  .run(specBrv, 'Assay (HPLC)', 98.0, 102.0, '%w/w');
db.prepare(`INSERT INTO spec_characteristic_limits (spec_id, name, lower_limit, upper_limit, uom) VALUES (?,?,?,?,?)`)
  .run(specBrv, 'Related Substances', null, 0.15, '%');
db.prepare(`INSERT INTO spec_characteristic_limits (spec_id, name, lower_limit, upper_limit, uom) VALUES (?,?,?,?,?)`)
  .run(specBrv, 'Water Content (KF)', null, 0.5, '%');

const insertLot = db.prepare(`
  INSERT INTO lots (lot_id, material_id, vendor_id, vendor_batch_no, mrr_number, mfg_date, qty_received, qty_on_hand, uom, container_count, status, step_index)
  VALUES (@lot_id,@material_id,@vendor_id,@vendor_batch_no,@mrr_number,@mfg_date,@qty,@qty,@uom,@containers,@status,@step_index)
`);
const lot1 = insertLot.run({ lot_id:'RM-2619-0081', material_id:matBrv, vendor_id:venSolara, vendor_batch_no:'SC-BRV-0442', mrr_number:null, mfg_date:'2026-11-18', qty:250, uom:'kg', containers:5, status:'Planned', step_index:0 }).lastInsertRowid;
const lot2 = insertLot.run({ lot_id:'RM-2619-0079', material_id:matMeoh, vendor_id:venVantage, vendor_batch_no:'VS-0117', mrr_number:'MRR-5213', mfg_date:'2026-10-02', qty:80, uom:'L', containers:4, status:'Issued', step_index:6 }).lastInsertRowid;
const lot3 = insertLot.run({ lot_id:'RM-2619-0083', material_id:matNaoh, vendor_id:venCrestline, vendor_batch_no:'CC-9951', mrr_number:'MRR-5244', mfg_date:'2026-11-20', qty:120, uom:'kg', containers:6, status:'Quarantined', step_index:2 }).lastInsertRowid;

db.prepare(`INSERT INTO test_requests (test_request_id, source_type, source_id, trigger_reason, spec_id, status, requested_by) VALUES (?,?,?,?,?,?,?)`)
  .run('TR-0391','rm_lot', 'RM-2619-0081', 'initial_receipt', specBrv, 'open', userIds.warehouse);

const insertBom = db.prepare(`INSERT INTO boms (bom_id, material_id, base_quantity) VALUES (?,?,?)`);
const bom = insertBom.run('BOM-BRV-API-01', matFg, 210).lastInsertRowid;

const insertPO = db.prepare(`INSERT INTO process_orders (process_order_id, bom_id, target_material, status, step_index) VALUES (?,?,?,'draft',0)`);
const po = insertPO.run('PO-1042', bom, 'Brivaracetam (Finished, Batch F-118)').lastInsertRowid;

db.prepare(`INSERT INTO process_order_components (process_order_id, component_material_id, standard_qty, uom, lot_id) VALUES (?,?,?,?,?)`)
  .run(po, matMeoh, 80, 'L', lot2);

const stages = [
  { name:'Charge', clearance:0 },
  { name:'React', clearance:1 },
  { name:'Workup', clearance:0 },
  { name:'Distill', clearance:1, qc:1 },
  { name:'Unload', clearance:0 },
];
const insertStage = db.prepare(`
  INSERT INTO process_order_stages (process_order_id, sequence, name, clearance_required, clearance_target_type, clearance_target_id, in_process_qc_required, status)
  VALUES (?,?,?,?,?,?,?, 'pending')
`);
stages.forEach((s, i) => {
  insertStage.run(po, i + 1, s.name, s.clearance ? 1 : 0, s.clearance ? 'equipment' : null, s.clearance ? 'REACTOR-R3' : null, s.qc ? 1 : 0);
});

db.prepare(`INSERT INTO audit_events (record_type, record_id, action, detail, actor_id) VALUES (?,?,?,?,?)`)
  .run('system', 'seed', 'Demo database seeded', 'Seeded 3 lots, 1 process order, 4 users.', null);

console.log('Seed complete:');
console.log(' users:    warehouse/warehouse123, qc/qc123, qa/qa123, production/prod123');
console.log(' lots:     RM-2619-0081 (fresh), RM-2619-0079 (issued), RM-2619-0083 (awaiting QC sampling)');
console.log(' process orders: PO-1042 (draft, ready to release)');
