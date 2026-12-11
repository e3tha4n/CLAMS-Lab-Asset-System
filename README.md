# Computer Laboratory Asset Management System (CLAMS)

Self-hosted laboratory inventory, equipment assignment, borrowing, and maintenance tracking system built with Python 3.14, embedded SQLite (WAL mode), Caddy, Cloudflare Tunnel, and optional Tailscale Funnel.

---

## 1. Architecture & How It Works

```text
Browser (HTTPS / HTTP)
   │
   ├──► Cloudflare Tunnel (clams-tunnel)  ──┐
   ├──► Tailscale Funnel (clams-tailscale) ─┼──► Caddy Proxy (clams-proxy :80 / 127.0.0.1:8080)
   └──► Localhost (http://127.0.0.1:8080) ──┘         │
                                                       ▼  (adds CSP + security headers)
                                              CLAMS App (clams-app :8080)
                                                       │  server.py (auth, CSRF, RBAC, REST API)
                                                       ▼
                                              SQLite WAL (/app/data/clams.sqlite3)
                                                       │
                                              Named Volume: clams-data
```

### Step-by-Step Request Lifecycle
1. **Static & Auth Delivery**: Visiting `/` or `/auth.html` serves the login page (`auth.html` + `static/css/auth.css` + `static/js/auth.js`). Unauthenticated requests to `/index.html` redirect to `/auth.html`, and unauthenticated `/api/*` calls return `401 Unauthorized`.
2. **Authentication & Session**: `POST /api/login` verifies `scrypt` password hashes, enforces per-IP rate limiting (10 attempts / 5 minutes), creates an `HttpOnly; SameSite=Strict` session cookie (`clams_session`), and returns a per-session `csrf` token.
3. **Bootstrap & SPA Rendering**: `/index.html` loads `static/js/app.js`, fetches `GET /api/session`, `GET /api/bootstrap`, and `GET /api/record-history`, and renders role-specific navigation and views.
4. **Mutations & Audit Trail**: Every `POST`/`PUT`/`DELETE`/`PATCH` call sends `X-CSRF-Token`, checks the caller's role in `server.py`, updates SQLite inside a transaction (`schema.sql`), and writes an entry to `activity_logs`.
5. **Persistence**: All data lives in the `clams-data` Docker volume (`/app/data/clams.sqlite3`), surviving container restarts and rebuilds.

---

## 2. User Roles & Workflow

| Role | Job & Permissions |
|---|---|
| **Administrator** | Full system control: user CRUD, role assignment, categories & locations CRUD, asset CRUD & archiving, assignments/returns, maintenance report/forward/update, Asset Records import/archive, and full Activity Log. |
| **Laboratory Technician** | Hardware & repair operator: create/edit assets, assign/return equipment, log & update maintenance statuses (`Under Inspection` -> `Under Repair` -> `Completed` / `Unrepairable`), and submit Asset Records. |
| **Instructor** | Lab supervisor: view inventory/categories/locations/reports, assign & return equipment, report issues, and **forward (`Pass to Technician`)** `Reported` tickets to a Laboratory Technician. |
| **User** | Lab user/reporter: view inventory & borrowed equipment, submit **Report a Problem** (`Defective` / `Under Maintenance`), and edit own username, display name, and password. |

### Maintenance Escalation Flow
1. **User** submits a problem report (`Report & Maintenance` -> **Report a Problem**). Asset becomes `Defective` or `Under Maintenance`; ticket starts as `Reported`.
2. **Instructor** (or Admin) opens `Maintenance` -> clicks **Pass to Technician**, selects an active `Laboratory Technician`, and adds notes. Ticket moves to `Under Inspection`.
3. **Laboratory Technician** repairs the unit and updates the ticket to `Completed` (restoring the asset to `Good` / `Available` or `Assigned`) or `Unrepairable` (marking it `Defective`).

---

## 3. Configure & Start

1. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Edit `.env`:
   - `CLAMS_ADMIN_USER`: initial Administrator username
   - `CLAMS_ADMIN_PASSWORD`: initial Administrator password (minimum **12** characters; regular user accounts require minimum **8** characters)
   - `CLOUDFLARE_TUNNEL_TOKEN`: token for your named Cloudflare Tunnel
   - `TS_AUTHKEY` *(optional)*: Tailscale auth key if using the `tailscale` profile
3. Start the stack (make sure Docker Desktop is running):
   ```powershell
   # Core stack (app + proxy + cloudflare tunnel)
   docker compose up --build -d

   # Full stack including Tailscale Funnel
   docker compose --profile tailscale up --build -d
   ```
   *(On Windows PowerShell, if `docker` is not on `PATH`, use `& "C:\Program Files\Docker\Docker\resources\bin\docker.exe"` instead of `docker`.)*
4. Open CLAMS:
   - **Local:** `http://127.0.0.1:8080/auth.html`
   - **Cloudflare Named Tunnel:** your configured Cloudflare Tunnel hostname
   - **Tailscale Funnel (if enabled):** check URL with `docker compose exec tailscale tailscale funnel status`

### Optional: Temporary Quick Tunnel (`trycloudflare.com`)
If your custom domain DNS is not active yet and you want an instant public HTTPS URL:
```powershell
docker run -d --name clams-quicktunnel --restart unless-stopped cloudflare/cloudflared:2025.2.1 tunnel --no-autoupdate --url http://host.docker.internal:8080
docker logs clams-quicktunnel --tail 20
```

---

## 4. Useful Commands

```powershell
# Check container status and health
docker compose --profile tailscale ps

# View live logs
docker compose logs -f app
docker compose logs -f proxy
docker compose logs -f tunnel
docker compose logs -f tailscale

# Rebuild only the app after code changes
docker compose --profile tailscale up --build -d app

# Stop containers (preserves clams-data database volume)
docker compose --profile tailscale down
```

> **Warning:** Never run `docker compose down -v` unless you intentionally want to delete the `clams-data` SQLite database volume.

---

## 5. Database Backup & Verification

Back up the live database safely using SQLite's online `.backup()` API (WAL-safe):

```powershell
docker compose exec -T app python -c "import sqlite3; src=sqlite3.connect('/app/data/clams.sqlite3'); dst=sqlite3.connect('/tmp/clams-backup.sqlite3'); src.backup(dst); dst.close(); src.close()"
docker compose cp app:/tmp/clams-backup.sqlite3 ./clams-backup.sqlite3
```

Or run the local backup script:
```powershell
python scripts/backup.py --db data/clams.sqlite3 --out-dir backups
```

---

## 6. Running Tests & Type Checks

```powershell
# Run all 16 unit and role-workflow tests
python -m unittest test_server.py -v

# Check JavaScript syntax
node --check static/js/api.js
node --check static/js/auth.js
node --check static/js/icons.js
node --check static/js/app.js

# Run Pyright / Pylance type check
npx.cmd --yes pyright server.py test_server.py scripts/backup.py
```
