# Computer Laboratory Asset Management System (CLAMS)

## Architecture

CLAMS is a self-hosted laboratory inventory, assignment, borrowing, and maintenance tracking system built with:

- **Application (`app`)**: Python 3.14 standard-library HTTP/API server (`server.py`) with embedded SQLite (`schema.sql`) persisted in the `clams-data` volume at `/app/data/clams.sqlite3`.
- **Reverse Proxy (`proxy`)**: Caddy (`caddy:2.9.1-alpine`) configured via `Caddyfile`, forwarding traffic to `app:8080` and adding security headers.
- **Public HTTPS Tunnel (`tunnel`)**: Cloudflare Tunnel (`cloudflare/cloudflared:2025.2.1`) routing public HTTPS traffic to `proxy:80` using `CLOUDFLARE_TUNNEL_TOKEN` from `.env`.

Frontend assets are organized under `static/css/` and `static/js/` and served by `server.py`.

## Configure and Start

1. Copy `.env.example` to `.env`:
   ```sh
   cp .env.example .env
   ```
2. Edit `.env` and set a unique `CLAMS_ADMIN_PASSWORD` (minimum 12 characters) and your `CLOUDFLARE_TUNNEL_TOKEN`.
3. Start the full stack (`app` + `proxy` + `tunnel`):
   ```sh
   docker compose up --build -d
   ```
4. Visit `http://127.0.0.1:8080/auth.html` locally, or open your configured Cloudflare Tunnel public HTTPS URL.

## Useful Commands

```sh
docker compose ps
docker compose logs -f app
docker compose logs -f proxy
docker compose down
```

`docker compose down` stops and removes containers while preserving the `clams-data` volume. Do not pass `-v` unless you intend to wipe the database.

## Database Backup and Restore

Back up the live database safely using SQLite's backup API:

```sh
docker compose exec -T app python -c "import sqlite3; src=sqlite3.connect('/app/data/clams.sqlite3'); dst=sqlite3.connect('/tmp/clams-backup.sqlite3'); src.backup(dst); dst.close(); src.close()"
docker compose cp app:/tmp/clams-backup.sqlite3 ./clams-backup.sqlite3
```

## Running Tests Locally

```sh
python -m unittest test_server.py -v
```

See [BACKEND-SETUP.md](BACKEND-SETUP.md) for additional configuration details.
