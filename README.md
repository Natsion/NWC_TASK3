# Verity

Verity turns overlapping US residential property feeds into a reviewable dataset. It keeps original rows, records every formatting change, and holds conflicting listings for a human decision. [DECISIONS.md](DECISIONS.md) explains the rules and tradeoffs.

## Run locally

Use Python 3.12 and Node.js 20 with npm. From the project root on Windows with PowerShell, run the following commands for a fresh installation.

```powershell
uv venv .venv --python 3.12
uv pip install -r requirements.txt
npm ci
npm run build
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

If uv is unavailable, use `python -m venv .venv` and `.\.venv\Scripts\python.exe -m pip install -r requirements.txt` for the first two commands. On macOS or Linux use `.venv/bin/python` for the interpreter. Once installed and built, only the last command is needed to restart.

Open [Verity](http://127.0.0.1:8000/) or [the API explorer](http://127.0.0.1:8000/docs). For frontend development run `npm run dev` in a second terminal. Vite proxies API calls to port 8000.

## Try the workflow

1. Choose **Import CSV**, select `data/messy-properties.csv`, inspect the first ten rows and confirm the mappings. The smaller `data/properties.csv` is an independent reference. Uploading both into one workspace triggers cross-import matching.
2. Compare the overview and **Data Quality** counts. The current view reflects decisions. Import history keeps the original snapshot. The queue and exports cover the workspace unless filtered.
3. Set a reviewer name in Settings. In **Review Queue**, filter by ambiguous date. Verify the source convention before approving or entering an ISO date. Rejecting leaves the original value in quarantine.
4. In **Duplicate Detection**, compare evidence, select fields and confirm a merge or keep the rows separate. Inspect the property’s sources and audit history after refreshing.
5. **Export** offers clean canonical records, original rows, records awaiting review, rejected rows and audit history. Import CSV fields as text in spreadsheet software to preserve ZIP codes and avoid evaluating untrusted cells as formulas.

In an empty test database the supplied messy file produced 187 rows, 516 formatting corrections, 31 clean rows, 156 requiring review and no rejected rows. The score moved from 80.2 to 85.7. The 119 candidate pairs formed 30 groups. These figures describe a verification run. The dashboard computes its own results.

## Architecture and rules

- React, TypeScript, Vite, Tailwind, React Router, Lucide and Recharts live in `src/`. FastAPI serves the compiled frontend from `dist/` and exposes `/api`.
- `backend/ingest.py` checks comma-separated UTF-8 files with Python CSV and Pandas, preserving original strings and extra columns. Limits are 10 MiB, 128 columns and 20,000 records. Malformed files fail as a unit.
- `backend/db.py` initializes versioned SQLite tables with foreign keys and append-only audit triggers. Preview stages the upload. `backend/workflow.py` promotes a confirmed batch in one transaction. Failed processing rolls back. New matches keep earlier trusted rows intact.
- `backend/engine.py` normalizes unambiguous representations, checks missing and invalid values, and flags outliers using thresholds and city-level median absolute deviation. Missing ZIPs are never guessed. Configure aliases and thresholds in `RULES_CONFIG`.
- `backend/matching.py` blocks by house number plus city or ZIP. RapidFuzz and weighted property evidence produce candidate pairs at 70 points. County records lead identity and characteristics. Current partner feeds lead asking price. Stale, suspicious or materially conflicting evidence needs an explicit decision. Every merge requires confirmation.
- `backend/reports.py` computes scores and exports. Start at 100 and deduct 30 for critical invalid values, 15 for missing required fields, 10 for suspicious values or malformed ZIPs and 5 for optional blanks. Use the largest penalty per field, plus 15 once per record with an unresolved duplicate. Before cleanup deduct 2 per reformatted field up to 10. Clamp at zero and average active records, including quarantined rows. See Settings for definitions and thresholds.

## Storage and optional AI

The default database is `verity.sqlite3` in the project root. To use a fresh workspace set `$env:VERITY_DATABASE_URL = "sqlite:///another-workspace.sqlite3"` before starting the server. Keep the database private. The app runs locally with no authentication. Reviewer names are self-reported and stored in the browser.

No key is required. Setting `OPENAI_API_KEY` in the server environment enables optional summaries and guidance using the official SDK. `OPENAI_MODEL` defaults to `gpt-4.1-mini`. Selected rule evidence and aggregate counts may leave the machine. The application validates structured responses, caches successful notes and falls back to local explanations on timeout or failure. AI has no write or merge authority. Tests simulate the provider.

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest backend -q
npm test
npm run build
npm run test:e2e
```

Browser tests need installed Google Chrome and the project virtual environment. They run against a temporary SQLite database with AI disabled. Screenshots go in `test-results/`.

## Limitations

The app targets local operations and modest batches. Property and review lists paginate in the browser. More than 25,000 candidate pairs stops a batch for subdivision. Postal checks use syntax and batch patterns without a live address directory. Similar listings may be missed, especially across inconsistent locations or unit designations. Importing the same file again creates a new batch. There is no one-click rollback of a completed import. Back up the database before major changes.
