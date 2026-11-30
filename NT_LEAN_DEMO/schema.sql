-- NT_LEAN_DEMO — lightweight demo database
-- Scoped down from the real Pharma OS / NeuraTrace entity model
-- (claude/Pharma-OS-05-Data-Model.md) to the tables the lean prototype
-- actually exercises: RM intake -> QC/QA -> Manufacturing (API template).
--
-- Deliberately simplified vs. the full spec for a fast, single-file demo DB:
--   * No multi-tenant columns (organization_id / site_id) — single-site demo.
--   * No Formulation-phase tables (ReferenceStandard, Reagent, Stability*,
--     TestCharacteristic/TestRun family) — out of scope per 01-PRD.md.
--   * ESignature is folded into the owning row (signed_by/signed_at) rather
--     than its own polymorphic table, to keep the schema to one file.
-- Column names and enums otherwise follow the real spec's field names.

PRAGMA foreign_keys = ON;

-- ---------- Users & roles ----------
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  persona       TEXT NOT NULL CHECK (persona IN ('warehouse','qc','qa','production')),
  name          TEXT NOT NULL,
  title         TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Master data ----------
CREATE TABLE materials (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  material_id TEXT UNIQUE NOT NULL,         -- e.g. MAT-0042
  name        TEXT NOT NULL,
  material_type TEXT NOT NULL DEFAULT 'raw_material',
  uom         TEXT NOT NULL DEFAULT 'kg',
  status      TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Draft','Pending QA approval','Active','Inactive','Suspended'))
);

CREATE TABLE vendors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor_id   TEXT UNIQUE NOT NULL,          -- e.g. VEN-0011
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Draft','Pending QA approval','Active','Inactive','Suspended'))
);

CREATE TABLE specs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id     TEXT UNIQUE NOT NULL,          -- e.g. SPEC-BRV-01
  material_id INTEGER NOT NULL REFERENCES materials(id),
  version     TEXT NOT NULL DEFAULT '1.0',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','superseded'))
);

CREATE TABLE spec_characteristic_limits (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  spec_id     INTEGER NOT NULL REFERENCES specs(id),
  name        TEXT NOT NULL,                 -- e.g. "Assay (HPLC)"
  lower_limit REAL,
  upper_limit REAL,
  target      TEXT,                          -- qualitative expected value, if not numeric
  uom         TEXT
);

-- ---------- Raw-material intake / Lot state machine ----------
-- status follows claude/Pharma-OS-05-Data-Model.md's Lot enum, trimmed to the
-- states the prototype's RM flow actually uses.
CREATE TABLE lots (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  lot_id          TEXT UNIQUE NOT NULL,        -- e.g. RM-2619-0081
  material_id     INTEGER NOT NULL REFERENCES materials(id),
  vendor_id       INTEGER REFERENCES vendors(id),
  vendor_batch_no TEXT,
  mrr_number      TEXT,
  mfg_date        TEXT,
  qty_received    REAL NOT NULL,
  qty_on_hand     REAL NOT NULL,
  uom             TEXT NOT NULL,
  container_count INTEGER NOT NULL DEFAULT 1,
  status          TEXT NOT NULL DEFAULT 'Planned'
                    CHECK (status IN ('Planned','Received','Quarantined','Sampled','UnderTest','Approved','Rejected','Issued','Disposed')),
  step_index      INTEGER NOT NULL DEFAULT 0,  -- drives the UI stepper: 0..6 against RM_STEPS
  performed_by    INTEGER REFERENCES users(id),
  checked_by      INTEGER REFERENCES users(id),
  expiry_date     TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE weight_verifications (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  lot_id            INTEGER NOT NULL REFERENCES lots(id),
  verified_by       INTEGER REFERENCES users(id),
  checked_by        INTEGER REFERENCES users(id),
  all_within_tolerance INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE container_weight_checks (
  id                      INTEGER PRIMARY KEY AUTOINCREMENT,
  weight_verification_id INTEGER NOT NULL REFERENCES weight_verifications(id),
  container_number       INTEGER NOT NULL,
  standard_qty            REAL NOT NULL,
  actual_qty               REAL NOT NULL,
  variance_pct             REAL NOT NULL
);

-- ---------- TestRequest — the generalized QC/QA module ----------
-- source_type / trigger_reason follow the real spec exactly; this is the one
-- table that makes RM intake, retest, and in-process QC all the same module.
CREATE TABLE test_requests (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  test_request_id  TEXT UNIQUE NOT NULL,        -- e.g. TR-0391
  source_type      TEXT NOT NULL CHECK (source_type IN ('rm_lot','in_process','intermediate','finished_good')),
  source_id        TEXT NOT NULL,               -- lots.lot_id or process_order_stages.id, by source_type
  trigger_reason   TEXT NOT NULL CHECK (trigger_reason IN ('initial_receipt','retest','production_request','in_process_check','stability_pull')),
  spec_id          INTEGER REFERENCES specs(id),
  ar_number        TEXT,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','sampling','tested','reviewed','disposed')),
  disposition      TEXT CHECK (disposition IN ('approved','rejected')),
  disposition_remarks TEXT,
  qa_disposed_by   INTEGER REFERENCES users(id),
  coa_number       TEXT,
  requested_by     INTEGER REFERENCES users(id),
  requested_at     TEXT NOT NULL DEFAULT (datetime('now')),
  stage_reference  TEXT
);

CREATE TABLE sampling_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  test_request_id  INTEGER NOT NULL REFERENCES test_requests(id),
  ar_number        TEXT NOT NULL,
  area_clean_and_ready INTEGER NOT NULL DEFAULT 1,
  ppe_available        INTEGER NOT NULL DEFAULT 1,
  labels_match         INTEGER NOT NULL DEFAULT 1,
  discrepancy_found    INTEGER NOT NULL DEFAULT 0,
  sampled_by       INTEGER REFERENCES users(id),
  checked_by       INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE samples (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  sampling_event_id  INTEGER NOT NULL REFERENCES sampling_events(id),
  container_number   INTEGER NOT NULL,
  sampled_qty        REAL NOT NULL
);

CREATE TABLE test_results (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  test_request_id  INTEGER NOT NULL REFERENCES test_requests(id),
  ar_number        TEXT,
  overall_result   TEXT CHECK (overall_result IN ('complies','does_not_comply')),
  retest_due_date  TEXT,
  confirmed_by     INTEGER REFERENCES users(id),
  qc_reviewed_by   INTEGER REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE test_result_lines (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  test_result_id   INTEGER NOT NULL REFERENCES test_results(id),
  characteristic   TEXT NOT NULL,
  result_value     TEXT NOT NULL,
  within_spec      INTEGER NOT NULL DEFAULT 1,
  instrument_id    TEXT,
  tested_by        INTEGER REFERENCES users(id),
  witnessed_by     INTEGER REFERENCES users(id)
);

-- ---------- Manufacturing (Process Order / API template) ----------
CREATE TABLE boms (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  bom_id      TEXT UNIQUE NOT NULL,            -- e.g. BOM-BRV-API-01
  material_id INTEGER NOT NULL REFERENCES materials(id),
  base_quantity REAL NOT NULL DEFAULT 1
);

CREATE TABLE process_orders (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  process_order_id TEXT UNIQUE NOT NULL,       -- e.g. PO-1042
  bom_id          INTEGER REFERENCES boms(id),
  target_material TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','released','in_progress','complete')),
  step_index      INTEGER NOT NULL DEFAULT 0,  -- drives the UI stepper against PO_STEPS
  actual_good_yield REAL,
  scrap_qty         REAL,
  finished_lot_id   INTEGER REFERENCES lots(id),
  released_by       INTEGER REFERENCES users(id),
  closed_by         INTEGER REFERENCES users(id),
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE clearance_checks (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  clearance_check_id  TEXT UNIQUE NOT NULL,
  target_type         TEXT NOT NULL CHECK (target_type IN ('production_line','equipment','area')),
  target_id           TEXT NOT NULL,
  overall_result      TEXT NOT NULL DEFAULT 'pass' CHECK (overall_result IN ('pass','fail')),
  performed_by        INTEGER REFERENCES users(id),
  performed_at         TEXT NOT NULL DEFAULT (datetime('now')),
  valid_until          TEXT
);

-- Charge / React / Workup / Distill / Unload for the API template
CREATE TABLE process_order_stages (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  process_order_id      INTEGER NOT NULL REFERENCES process_orders(id),
  sequence              INTEGER NOT NULL,
  name                  TEXT NOT NULL,
  clearance_required    INTEGER NOT NULL DEFAULT 0,
  clearance_target_type TEXT CHECK (clearance_target_type IN ('production_line','equipment','area')),
  clearance_target_id   TEXT,
  clearance_check_id    INTEGER REFERENCES clearance_checks(id),
  in_process_qc_required INTEGER NOT NULL DEFAULT 0,
  test_request_id       INTEGER REFERENCES test_requests(id),
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','complete','on_hold')),
  started_at            TEXT,
  started_by            INTEGER REFERENCES users(id),
  completed_at          TEXT,
  completed_by          INTEGER REFERENCES users(id)
);

CREATE TABLE process_order_parameters (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  process_order_stage_id   INTEGER NOT NULL REFERENCES process_order_stages(id),
  parameter_name           TEXT NOT NULL,
  parameter_value          REAL NOT NULL,
  uom                      TEXT,
  recorded_by              INTEGER REFERENCES users(id),
  recorded_at              TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE process_order_components (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  process_order_id   INTEGER NOT NULL REFERENCES process_orders(id),
  component_material_id INTEGER NOT NULL REFERENCES materials(id),
  standard_qty       REAL NOT NULL,
  actual_qty         REAL,
  lot_id             INTEGER REFERENCES lots(id),
  uom                TEXT NOT NULL,
  issued_at          TEXT,
  issued_by          INTEGER REFERENCES users(id)
);

-- ---------- Inventory ledger (trimmed) ----------
CREATE TABLE material_document_items (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  movement_type  TEXT NOT NULL CHECK (movement_type IN ('GR','GR_PROD','SAMPLE_DRAW','STATUS_RELEASE','STATUS_REJECT','ISSUE_TO_PROD','REVERSAL')),
  lot_id         INTEGER REFERENCES lots(id),
  qty            REAL NOT NULL,
  reference_type TEXT,
  reference_id   TEXT,
  posted_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------- Audit trail ----------
CREATE TABLE audit_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  record_type TEXT NOT NULL,       -- 'lot' | 'test_request' | 'process_order' | 'user'
  record_id   TEXT NOT NULL,
  action      TEXT NOT NULL,
  detail      TEXT,
  actor_id    INTEGER REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_lots_status ON lots(status);
CREATE INDEX idx_tr_status ON test_requests(status);
CREATE INDEX idx_po_status ON process_orders(status);
CREATE INDEX idx_audit_record ON audit_events(record_type, record_id);
