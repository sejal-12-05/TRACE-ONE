# TRACE-ONE

**Missingness-Aware Spatiotemporal Evidence Linking and Follow-up Prioritisation for One Health Surveillance**

TRACE-ONE is a research prototype for connecting potentially related human, animal, and environmental observations while explicitly representing evidence quality, uncertainty, and investigation follow-up. The interface uses synthetic demonstration records only.

> **Responsible-use notice:** TRACE-ONE does not diagnose disease, establish transmission or causation, or make public-health decisions. Candidate links are review suggestions. Missing information reduces observability and creates follow-up work; it is never treated as evidence of increased disease risk.

## What is included

The application has seven shared-theme modules:

1. **Intelligence Overview** — report and investigation metrics, status, alerts, map, and reporting activity.
2. **Geo-Intelligence** — filtered GIS map with selectable Esri basemaps, India state boundaries, and synthetic observation details.
3. **Relationship Engine** — clickable evidence-link network, ranked candidate pairs, and per-edge explanations.
4. **Missing Evidence** — missing-field work queue, evidence completeness, and follow-up recommendations.
5. **Uncertainty & Evidence** — relationship score breakdown, supporting evidence, limitations, and uncertainty.
6. **Investigation Centre** — persistent status/priority/note updates and configurable prototype SLA aging.
7. **Research Laboratory** — generated labelled-pair metrics, confusion matrices, configurable simulations, and CSV/print exports.

The interface is responsive and follows a consistent charcoal, amber, and restrained status-color theme. Dashboard metrics and investigation records are fetched from the API, not authored as fixed frontend counts.

## Architecture

```mermaid
flowchart LR
  UI[React + TypeScript / Vite] -->|JSON API| API[FastAPI]
  UI --> MAP[Leaflet + Esri GIS layers + geoBoundaries]
  UI --> CHARTS[Recharts]
  API --> ENGINE[Spatiotemporal scoring and missingness]
  API --> SQLITE[(SQLite)]
  ENGINE --> EVAL[Generated labelled-pair evaluation]
  ENGINE --> SIM[Missingness scenario simulation]
```

### Technology

- Frontend: React, TypeScript, Vite, React Router, Recharts, Lucide, Leaflet.
- Backend: Python, FastAPI, Pydantic, SQLAlchemy, SQLite.
- Tests: Pytest and Vitest scripts.

SQLAlchemy models define the report, investigation, and simulation-run schema on SQLite. SQLite is chosen for this self-contained prototype; a server database can be configured if the deployment needs it. Leaflet's default dark GIS layer combines Esri's public World Dark Gray canvas with transparent Esri reference and transportation layers for roads, waterways, place labels, and geographic context. The layer control also offers Esri's World Topographic Map. Esri's service-provided attribution is kept visible.

India state/UT outlines and labels are rendered from the locally served [geoBoundaries IND ADM1 GeoJSON](https://www.geoboundaries.org/), sourced from the DataMeet India community (2011; CC BY 2.5 IN). Its attribution is displayed in the map. The report markers remain synthetic backend records and are not outbreak locations.

## Data and methods

The API seeds a deterministic demonstration dataset once into `backend/trace_one.sqlite`. It contains human-health, animal-health, and environmental observations, deliberately incomplete follow-up/source/location fields, clustered synthetic records, unrelated nearby observations, and a possible duplicate. Existing investigator updates are retained across refreshes and application restarts.

For each candidate report pair, the transparent rule-based scorer calculates:

- Temporal similarity within a seven-day window.
- Geographic similarity within a 120 km review radius using Haversine distance.
- Shared-region match.
- Average source reliability.
- Evidence completeness.

The relationship score weights these signals (0.38, 0.32, 0.12, 0.10, and 0.08 respectively). Candidate links include their component values, missing fields, distance, and plain-language reasons. A separate proximity baseline uses temporal and geographic similarity only. Scores are not calibrated probabilities.

The evaluation endpoint calculates precision, recall, F1, and confusion matrices from generated group labels and predictions over the synthetic report-pair set. The current dataset has 33 reports (528 all-pairs comparisons); labels and features are generated together, thresholds are development choices, and there is no independent held-out validation split. Even perfect scores are not evidence of generalization, calibrated probabilities, transmission, or clinical performance. Ground-truth groups are used only to form evaluation labels and are not passed into the pair scorer.

The simulation endpoint applies missing-follow-up percentage, reporting delay, duplicate frequency, location precision, and unrelated-nearby-event parameters to an in-memory copy of the synthetic report set. It reports item counts separately from unique affected-record counts, tracks evidence gaps separately from reporting delays, avoids suggesting links to unrelated nearby records using the evidence-aware review threshold, and identifies new, reused, and closed follow-up task assignments. Each run is saved to simulation history; resetting the form clears the displayed result and restores all parameter defaults without deleting history or changing source reports/investigations. Missing evidence reduces completeness and raises uncertainty, but does not increase disease risk or relationship confidence.

The missing-evidence queue assigns each unresolved evidence field a stable work-item ID and links it to an open investigation or an explicit follow-up task ID. Closed records remain visible as closed historical gaps, with no active task assignment. CSV export supports the current queue search, category, priority, and status filters. Evidence-gap item counts, unique affected-record counts, duplicate review items, and reporting-delay items are distinct measures. Future-dated synthetic report timestamps are marked in the queue rather than silently rewritten.

### Persistence and SLA

- New synthetic reports are persisted and create an open follow-up investigation.
- Investigation status, priority, notes, and history are persisted in SQLite.
- Age is current time minus creation time.
- SLA breach means an investigation remains open beyond its configured deadline.
- Seed SLA windows are demonstration settings, not official public-health standards.

## Run locally

### 1. Start the API

From `TRACE-ONE/backend`:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
$env:TRACE_ONE_WRITE_TOKEN = (python -c "import secrets; print(secrets.token_urlsafe(32))")
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

API health: <http://127.0.0.1:8000/api/health>  
Interactive API reference: <http://127.0.0.1:8000/docs>
Read-only API endpoints remain public. Report creation, investigation updates, and simulation creation require the token configured in `TRACE_ONE_WRITE_TOKEN`. Set it only in the backend process environment; do not commit it.

### 2. Start the frontend

In another terminal, from `TRACE-ONE/frontend`:

```powershell
npm install
npm run dev
```

Open the Vite URL (normally <http://localhost:5173>). The frontend expects the API at `http://127.0.0.1:8000/api`.
For a different API URL, set `VITE_API_BASE_URL` in the frontend build environment; if unset, the local API URL above is used.

## Free Render demo deployment

The root `render.yaml` defines a free FastAPI web service and a static frontend. It disables automatic deploys; review and trigger deploys manually in Render. Connect the GitHub repository to Render and create the services from this Blueprint.

During Blueprint setup, provide:

- `CORS_ORIGINS`: the exact frontend origin, such as `https://trace-one-frontend.onrender.com` (no path or trailing slash).
- `VITE_API_BASE_URL`: the backend URL ending in `/api`, such as `https://trace-one-api.onrender.com/api`.
- `TRACE_ONE_WRITE_TOKEN`: a long, unique demo write token, stored only in the backend service environment. Share it only with trusted judges/operators.

Render may assign a different service hostname if a name is unavailable. Use the actual URLs shown in the Render dashboard. If either URL changes, update the matching environment variable and redeploy; the Vite URL is embedded at frontend build time. The static-site rewrite in the Blueprint supports direct visits and refreshes on React Router routes. The API health check uses `/api/health`.

This free configuration intentionally keeps the existing SQLite backend and uses fresh synthetic demo data. The SQLite database is excluded from Git. Render Free web services have an ephemeral filesystem and cannot attach a persistent disk: database writes, investigation updates, and simulation history can be lost when the service spins down, restarts, or redeploys. The app seeds demonstration records when it starts with an empty database. Expect a cold-start delay after inactivity; do not use this deployment for durable data.

### Public write access

Read-only endpoints remain public. Report creation, investigation updates, and simulation creation require an `Authorization: Bearer` token checked by the backend using a constant-time comparison. On the first write in a browser tab, the frontend prompts the operator for the token and keeps it only in memory until the tab reloads. The token is sent with write requests over HTTPS; it is not embedded in the frontend build, stored in a frontend environment variable, or committed to Git. Configure `TRACE_ONE_WRITE_TOKEN` only in the backend environment. Missing server configuration fails closed: write requests return `503`, while read-only pages remain available. CORS is not an authentication mechanism; rate limiting remains a useful additional safeguard for public hosting.

## API endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | API/data status |
| GET | `/api/dashboard` | Dashboard metrics, records, alerts, and investigation overview |
| GET | `/api/events` | Synthetic observation records with optional category/location/search filters |
| POST | `/api/reports` | Validate and persist a synthetic report and follow-up investigation |
| GET | `/api/relationships` | Explainable candidate report pairs |
| GET | `/api/missing` | Missing evidence and suggested follow-up queue |
| GET | `/api/missing-work-queue` | Evidence gaps, duplicate reviews, and reporting-delay items with status and task assignment |
| GET | `/api/data-quality` | Possible duplicate and delayed-report checks |
| GET | `/api/investigations` | Persistent investigation register with aging and SLA state |
| PATCH | `/api/investigations/{id}` | Update status, priority, SLA target, or append an investigation note |
| GET | `/api/sla` | Median closure/escalation time and overdue rates |
| GET | `/api/evaluation` | Calculated baseline and evidence-aware metrics |
| GET | `/api/simulations` | Persisted synthetic scenario history |
| POST | `/api/simulations` | Run and persist a scenario result |
| GET | `/api/exports/{events,relationships,missing,investigations,simulations,evaluation}.csv` | Download CSV data |

## Tests

From the backend directory:

```powershell
python -m pytest
```

From the frontend directory:

```powershell
npm test
npm run build
```

## Limitations and future work

- The dataset and geographic markers are synthetic; their locations do not describe actual outbreaks.
- The rule-based score is not a calibrated probability and has not been validated for operational use.
- Simulation uncertainty penalties are synthetic review indicators and are not calibrated disease-risk measures.
- Existing seeded timestamps can be later than the current clock; the interface labels such records as future-dated synthetic data.
- SQLite is suitable for the self-contained prototype, not concurrent multi-organization deployment.
- The prototype has no authentication, external source ingestion, clinical validation, or production alerting.
- Future research could add validated source-specific reliability, configurable review thresholds, more complete scenario transforms, audit permissions, calibration analysis, and PostgreSQL deployment.
