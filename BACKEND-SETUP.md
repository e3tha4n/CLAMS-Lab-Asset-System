# CLAMS backend setup (pre-Docker)

The backend foundation uses the Python standard library and SQLite. It adds relational tables and HTTP API endpoints without importing, resetting, or deleting the records held in existing browser `localStorage`.

## Start locally

Requires Python 3.11 or later. No third-party Python packages are required.

In PowerShell, set a first administrator account and start the server:

```powershell
$env:CLAMS_ADMIN_USER = 'admin'
$env:CLAMS_ADMIN_PASSWORD = 'replace-with-a-unique-password-at-least-12-characters'
python server.py
```

Open `http://127.0.0.1:8080/auth.html`. Do not use the former hardcoded demonstration credentials. The administrator account is created only on first startup when both variables are set; later environment password changes do not replace its password.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `CLAMS_ADMIN_USER` | unset | Initial administrator username. |
| `CLAMS_ADMIN_PASSWORD` | unset | Initial administrator password; 12+ characters required. |
| `CLAMS_DB_PATH` | `data/clams.sqlite3` | SQLite database file path. |
| `CLAMS_HOST` | `127.0.0.1` | Listening interface. Keep loopback unless deployed behind a trusted proxy. |
| `CLAMS_PORT` | `8080` | HTTP listening port. |
| `CLAMS_SECURE_COOKIE` | `0` | Set to `1` when HTTPS is terminated in front of the app. |

The database enables foreign keys and WAL mode. Back up the database file and its WAL state using SQLite-aware backup tooling while the server is active.

## Docker Compose

The approved Compose setup builds a single application container. SQLite remains embedded; no database service or database port is used. The named `clams-data` volume stores `/app/data/clams.sqlite3` and its SQLite WAL files. The container listens on port 8080, while the host mapping is bound to `127.0.0.1` by default.

1. Copy `.env.example` to `.env`.
2. Set a unique `CLAMS_ADMIN_PASSWORD` of at least 12 characters in `.env`.
3. Start the app with `docker compose up --build -d`.
4. Open `http://127.0.0.1:8080/auth.html`.

Use `docker compose logs -f app` to inspect startup. Stop the service with `docker compose down`; this keeps the named data volume. **Do not use `docker compose down -v`** if you need to retain the SQLite database. The container image uses the pinned `python:3.14.10-slim-bookworm` base and runs as an unprivileged user. Its health check calls `/healthz`, which checks SQLite access.

For local HTTP, keep `CLAMS_SECURE_COOKIE=0`. Set it to `1` only when HTTPS is provided in front of the app. The default published port is loopback-only; change the Compose binding deliberately if remote access is required, and use HTTPS and an appropriate reverse proxy before exposing it beyond the local machine.

The Docker build excludes `.env`, Python caches, and local database files. Existing browser `localStorage` records are not copied into the image or imported into SQLite.

## Current integration

The dashboard and Asset Records pages load shared data through the authenticated SQLite API. Asset create/update/archive, category and location management, assignments and returns, and maintenance reporting/status changes persist to SQLite. Dashboard counts and reports use those records. Asset archival is a soft archive; assignment and maintenance history remains linked to the retained asset row.

Asset Records stores its history in `record_history`. `legacy_id` is unique and supports safe repeat imports. In **Asset Records**, choose **Import this browser's saved data** to bring in the current browser's `clams-prototype-v1` dashboard snapshot and `clams-record-history-v1` history. Matching existing asset tags are not overwritten; assignments, loans, and maintenance are imported only when a matching asset is available. The import does not remove or modify browser localStorage. Repeat the action in each browser that contains prior records.

The import button is intended for an Administrator or Laboratory Technician account. Authenticated users can read the records allowed by the API. Public registration is disabled. The built-in HTTP server is for local development; production still needs HTTPS, operational logging, backups, rate limiting, and a hardened reverse proxy.
