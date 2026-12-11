# CLAMS — Oral Defense & Architecture Prep Guide

## 1. End-to-End Request & Traffic Flow

```text
User Browser (HTTPS / HTTP)
   │
   ├──► Cloudflare Edge (clams-tunnel)  ──┐
   ├──► Tailscale Funnel (clams-tailscale)┼──► clams-proxy [caddy:2.9.1-alpine] (127.0.0.1:8080 -> :80)
   └──► Localhost (127.0.0.1:8080) ───────┘         │  reverse_proxy app:8080 + CSP & security headers
                                                    ▼
                                               clams-app [clams-app:1.0 / python:3.14.10-slim-bookworm]
                                                    │  server.py (scrypt auth, CSRF, 4-role RBAC, rate limit)
                                                    ▼
                                               SQLite WAL DB [/app/data/clams.sqlite3] ◄──► Volume: clams-data
```

---

## 2. How Each Layer Works

1. **Reverse Proxy (`Caddyfile` / `clams-proxy`)**:
   - Terminates internal HTTP on `:80`, enables `gzip`, removes the `Server` header, and adds `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: same-origin`, and `Content-Security-Policy` (`script-src 'self'`).
   - Passes `X-Forwarded-Proto` and `X-Forwarded-For` to `app:8080` so `CLAMS_SECURE_COOKIE=auto` sets `Secure` cookies over HTTPS tunnels while still working over local HTTP.
2. **Application (`server.py` / `clams-app`)**:
   - Zero third-party Python dependencies (pure Python 3.14 standard library).
   - `scrypt` password hashing with random 16-byte salts + constant-time `hmac.compare_digest`.
   - `HttpOnly; SameSite=Strict` session cookies + per-session `X-CSRF-Token` validation on all state-changing requests.
   - 4-role RBAC (`Administrator`, `Laboratory Technician`, `Instructor`, `User`) enforced on every API route in `server.py` and mirrored in `static/js/app.js`.
3. **Database (`schema.sql` / SQLite WAL)**:
   - Uses `PRAGMA foreign_keys=ON`, `PRAGMA journal_mode=WAL`, and `PRAGMA busy_timeout=10000` for safe concurrent reads/writes.
   - Enforces data integrity at the DB level (`UNIQUE` asset tags, partial unique index `one_active_assignment_per_asset`, `CHECK` constraints on roles, cost, conditions, and dates).
4. **Public Tunnels**:
   - `clams-tunnel` (`cloudflare/cloudflared:2025.2.1`) connects outbound via QUIC to Cloudflare Edge using `CLOUDFLARE_TUNNEL_TOKEN`.
   - `clams-tailscale` (`tailscale/tailscale:v1.78.3`, optional `--profile tailscale`) uses `tailscale-serve.json` and `tailscale-data` volume for persistent Tailscale Serve/Funnel HTTPS.

---

## 3. Why Data Persists Across Restarts

- `clams-data` is a **named Docker volume** mounted at `/app/data` inside `clams-app`.
- `docker compose down` stops and removes containers and the bridge network (`clams-network`), **but preserves named volumes** (`clams-data`, `caddy-data`, `caddy-config`, `tailscale-data`).
- When `docker compose up -d` starts again, `clams-app` remounts `clams-data` at `/app/data/clams.sqlite3`. `initialize()` runs `CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE`, keeping all existing users, assets, assignments, maintenance tickets, and audit logs intact.
- *(Only `docker compose down -v` deletes named volumes.)*

---

## 4. Key Configuration Files Explained

- **`compose.yaml`**:
  - **Pinned image tags** (`caddy:2.9.1-alpine`, `cloudflare/cloudflared:2025.2.1`, `tailscale/tailscale:v1.78.3`, `python:3.14.10-slim-bookworm`) ensure reproducible builds (no `:latest`).
  - **`depends_on` + `condition: service_healthy`**: `proxy` waits for `app`'s `/healthz`; `tunnel` and `tailscale` wait for `proxy`.
  - **`restart: unless-stopped`**: Automatically brings containers back after crashes or reboots.
  - **Container hardening on `app`**: `read_only: true`, `tmpfs: /tmp:size=16m,mode=1777`, `cap_drop: [ALL]`, `no-new-privileges:true`, non-root user `10001:10001`.
- **`.env` vs `.env.example`**:
  - Real secrets (`CLAMS_ADMIN_PASSWORD`, `CLOUDFLARE_TUNNEL_TOKEN`, `TS_AUTHKEY`) stay strictly in `.env` (gitignored/dockerignored). `.env.example` contains safe placeholders only.

---

## 5. Live Troubleshooting & Verification Commands

```powershell
# Check all containers and health status
docker compose --profile tailscale ps

# Inspect logs
docker compose logs -f app
docker compose logs -f proxy
docker compose logs -f tunnel
docker compose logs -f tailscale

# Validate resolved Compose config and inspect app container
docker compose config
docker inspect clams-app

# Run automated unit tests (16 tests)
python -m unittest test_server.py -v

# Check Tailscale Funnel status
docker compose exec tailscale tailscale funnel status
```

---

## 6. Automated Database Backup

Run inside the container using SQLite's online `.backup()` API (WAL-safe):

```powershell
docker compose exec -T app python -c "import sqlite3; s=sqlite3.connect('/app/data/clams.sqlite3'); d=sqlite3.connect('/tmp/backup.sqlite3'); s.backup(d); d.close(); s.close()"
docker compose cp app:/tmp/backup.sqlite3 ./clams-backup.sqlite3
```

Or locally with `scripts/backup.py`:

```powershell
python scripts/backup.py --db data/clams.sqlite3 --out-dir backups
```
