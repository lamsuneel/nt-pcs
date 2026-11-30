# NT_LEAN_DEMO

A lightweight relational database and API for NeuraTrace Pharma OS, matching
the real entity model (`Lot`, `TestRequest`, `SamplingEvent`, `TestResult`,
`ProcessOrder`/`ProcessOrderStage`/`ProcessOrderComponent`, `ClearanceCheck`,
the inventory ledger, and the audit trail) at a scale that fits one SQLite
file — the backend counterpart to the front-end at `NeuraTrace Pharma OS`.

This lives at `NT_LEAN_DEMO/` inside the `nt-pcs` repo, separate from the
Next.js app at the repo root — its own `package.json`, own dependencies, own
deploy. Run every command below from inside this folder.

## What's in here

- `schema.sql` — the full table definitions. Column and enum names follow the
  real spec (`Pharma-OS-05-Data-Model.md`) directly; a short comment at the
  top of the file lists the simplifications made to fit a single-file demo
  (no multi-tenant columns, no Formulation-phase tables).
- `db.js` — opens (and auto-creates) a SQLite database file using
  `better-sqlite3`.
- `seed.js` — seeds four role accounts and a starting set of records: one
  fresh RM lot, one already-issued lot, one lot waiting on QC, and one
  Process Order ready to release. Run with `--reset` to wipe and reseed.
- `server.js` — a small Express API: login, list/detail for Lots and Process
  Orders, one endpoint per workflow step (Gate Receipt, Weight Verification,
  QC Sampling, QC Test Entry, QA Disposition, Issue to Production, Process
  Order release, stage completion + Clearance Check, the in-process QC loop,
  Goods Issue, Order Completion), and the audit trail.
- `Dockerfile` — containerizes the API for any container host.

## Run it locally

```bash
npm install
npm run seed      # creates data/nt_lean_demo.db and seeds it
npm start         # http://localhost:3000
```

`GET /api/health` confirms it's up. `GET /api/lots`, `GET /api/process-orders`,
and `GET /api/audit` are good first calls to see real rows coming back.

## What's needed to deploy

This is currently **not deployed anywhere** — it only runs where you start it.
To put it on the internet, it needs:

1. **A place to run a small Node process** — any of these work with no code
   changes:
   - **Render** (Web Service, free/starter tier): connect the repo, set the
     service's **root directory** to `NT_LEAN_DEMO`, build command
     `npm install`, start command `npm run seed && npm start`. Add a 1 GB
     persistent disk mounted at `/app/data` if you want the SQLite file to
     survive restarts/redeploys (otherwise each deploy starts fresh).
   - **Fly.io**: run `fly launch` from inside `NT_LEAN_DEMO/` — it picks up
     the `Dockerfile` automatically; attach a small volume at `/app/data`
     with `fly volumes create`.
   - **Railway**: "Deploy from GitHub", set the service's root directory to
     `NT_LEAN_DEMO`; it picks up the `Dockerfile`; add a volume at
     `/app/data` under the service's Settings → Volumes.
2. **A persistent volume for the SQLite file**, if the data should survive a
   redeploy — SQLite is file-based, so without a mounted volume each new
   deploy starts from an empty, re-seeded database.
3. **The front-end pointed at this API's URL** — the NeuraTrace Pharma OS
   screens currently keep their own state in the browser; wiring them to this
   API (swap the local read/write calls for `fetch()` calls to these
   endpoints) is the one piece of integration work left, and the schema/field
   names were kept identical on purpose to make that swap mechanical.

None of the three platforms above need payment for this size of workload; all
have a free or ~$5/mo tier sufficient for a single small SQLite-backed API.

## Credentials

Seeded accounts are `warehouse`, `qc`, `qa`, `production`, each with its own
password (set in `seed.js`). These are demo-tier credentials — replace
`password_hash` with real password hashing (e.g. `bcrypt`) before this ever
holds real data.
