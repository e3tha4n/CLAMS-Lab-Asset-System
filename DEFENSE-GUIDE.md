# CLAMS — Oral Defense & Architecture Prep Guide

## 1. End-to-End Request & Traffic Flow

```text
User Browser (HTTPS)
   │
   ▼
Cloudflare Edge (https://www.plattechmode.com)
   │  (encrypted QUIC tunnel via CLOUDFLARE_TUNNEL_TOKEN)
   ▼
clams-tunnel  [cloudflare/cloudflared:2025.2.1]  (clams-network)
   │  http://proxy:80
   ▼
clams-proxy   [caddy:2.9.1-alpine]               (clams-network, also bound to 127.0.0.1:8080)
   │  reverse_proxy app:8080 + security headers + X-Forwarded-Proto
   ▼
clams-app     [clams-app:1.0 / python:3.14.10-slim-bookworm]
   │  server.py (HTTP/API, scrypt auth, CSRF, rate limit)
   ▼
SQLite WAL DB [/app/data/clams.sqlite3] ◄──► Named Docker Volume: clams-data
```

## 2. Why Data Persists Across `docker compose down` and `docker compose up -d`

- `clams-data` is a **named Docker volume** mounted at `/app/data` inside `clams-app`.
- `docker compose down` stops and removes containers (`clams-app`, `clams-proxy`, `clams-tunnel`) and the bridge network (`clams-network`), **but preserves named volumes**.
- When `docker compose up -d` starts again, `clams-app` remounts `clams-data` at `/app/data/clams.sqlite3`, and `schema.sql` uses `CREATE TABLE IF NOT EXISTS` and `INSERT OR IGNORE`, so existing records are untouched.
- *(Only `docker compose down -v` deletes named volumes.)*

## 3. Explaining Every File & Block

- **`compose.yaml`**:
  - **Pinned tags** (`caddy:2.9.1-alpine`, `cloudflare/cloudflared:2025.2.1`, `python:3.14.10-slim-bookworm`) ensure reproducible builds (never `:latest`).
  - **`depends_on` + `condition: service_healthy`**: `proxy` waits for `app`'s `/healthz` check; `tunnel` waits for `proxy` to be healthy.
  - **`restart: unless-stopped`**: Automatically restarts containers after crashes or host reboots.
  - **`clams-network`**: Isolated bridge network so containers resolve each other by service name (`app`, `proxy`).
  - **Hardening on `app`**: `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges:true`, non-root UID `10001`.
- **`Caddyfile`**:
  - Listens on `:80`, compresses responses (`encode gzip`), adds `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and proxies to `app:8080`.
- **`.env` vs `.env.example`**:
  - Real credentials (`CLAMS_ADMIN_PASSWORD`, `CLOUDFLARE_TUNNEL_TOKEN`) stay in `.env` (gitignored/dockerignored). `.env.example` contains placeholders only.

## 4. Live Troubleshooting Commands (Allowed During Defense)

```sh
docker compose ps
docker compose logs -f app
docker compose logs -f proxy
docker compose logs -f tunnel
docker compose config
docker inspect clams-app
```

## 5. Automated Database Backup

Run inside the container using SQLite's online `.backup()` API (safe with WAL mode):

```sh
docker compose exec -T app python -c "import sqlite3; s=sqlite3.connect('/app/data/clams.sqlite3'); d=sqlite3.connect('/tmp/backup.sqlite3'); s.backup(d); d.close(); s.close()"
docker compose cp app:/tmp/backup.sqlite3 ./clams-backup.sqlite3
```

Or locally with `scripts/backup.py`:

```sh
python scripts/backup.py --db data/clams.sqlite3 --out-dir backups
```
