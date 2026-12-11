"""Small standard-library HTTP/API server for CLAMS; no third-party packages."""
from __future__ import annotations

import hashlib
import hmac
import json
import math
import mimetypes
import os
import secrets
import sqlite3
import threading
import time
from http import HTTPStatus
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from datetime import date
from typing import Literal, overload
from urllib.parse import parse_qs, unquote, urlparse

ROOT = Path(__file__).resolve().parent
STATIC_ROOT = (ROOT / "static").resolve()
DB_PATH = Path(os.environ.get("CLAMS_DB_PATH", ROOT / "data" / "clams.sqlite3"))
HOST = os.environ.get("CLAMS_HOST", "127.0.0.1")
PORT = int(os.environ.get("CLAMS_PORT", "8080"))
SECURE_COOKIE_MODE = os.environ.get("CLAMS_SECURE_COOKIE", "0").strip().lower()
SESSION_SECONDS = 8 * 60 * 60
ROLES = {"Administrator", "Laboratory Technician", "Instructor", "User"}
LOGIN_WINDOW_SECONDS = 300
LOGIN_MAX_ATTEMPTS = 10
_LOGIN_LOCK = threading.Lock()
_LOGIN_FAILURES: dict[str, list[float]] = {}


class ClosingConnection(sqlite3.Connection):
    def __exit__(self, exc_type, exc, traceback):
        try:
            return super().__exit__(exc_type, exc, traceback)
        finally:
            self.close()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=10, factory=ClosingConnection)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=10000")
    return conn


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"scrypt${salt.hex()}${digest.hex()}"


def initialize() -> None:
    with connect() as conn:
        conn.executescript((ROOT / "schema.sql").read_text(encoding="utf-8"))
        # Migrate existing users table if it still has the 3-role CHECK constraint.
        row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").fetchone()
        if row and "'User'" not in (row["sql"] or ""):
            conn.execute("PRAGMA foreign_keys=OFF")
            conn.executescript("""
                CREATE TABLE users_new (
                  id INTEGER PRIMARY KEY,
                  username TEXT NOT NULL UNIQUE,
                  display_name TEXT NOT NULL,
                  password_hash TEXT NOT NULL,
                  role TEXT NOT NULL CHECK (role IN ('Administrator','Laboratory Technician','Instructor','User')),
                  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
                  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                INSERT INTO users_new(id,username,display_name,password_hash,role,active,created_at)
                  SELECT id,username,display_name,password_hash,role,active,created_at FROM users;
                DROP TABLE users;
                ALTER TABLE users_new RENAME TO users;
            """)
            conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (int(time.time()),))
        username, password = os.environ.get("CLAMS_ADMIN_USER"), os.environ.get("CLAMS_ADMIN_PASSWORD")
        if username and password:
            if len(password) < 12:
                raise RuntimeError("CLAMS_ADMIN_PASSWORD must contain at least 12 characters")
            stored = hash_password(password)
            conn.execute("INSERT OR IGNORE INTO users(username,display_name,password_hash,role) VALUES(?,?,?,'Administrator')",
                         (username, username, stored))


def password_matches(password: str, stored: str) -> bool:
    try:
        algorithm, salt_hex, digest_hex = stored.split("$")
        if algorithm != "scrypt":
            return False
        actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=2**14, r=8, p=1)
        return hmac.compare_digest(actual.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


class Handler(BaseHTTPRequestHandler):
    server_version = "CLAMS/1.0"

    def log_message(self, format: str, *args: object) -> None:
        # Keep request logs useful without including request bodies or cookies.
        super().log_message(format, *args)

    def reply(self, status: int, body: object, headers: dict[str, str] | None = None) -> None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(payload)

    def fail(self, status: int, message: str) -> None:
        self.reply(status, {"error": message})

    def body(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 5_000_000:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
            return data
        except (ValueError, json.JSONDecodeError):
            raise ValueError("Invalid JSON request")

    def session(self) -> sqlite3.Row | None:
        jar = SimpleCookie(self.headers.get("Cookie", ""))
        morsel = jar.get("clams_session")
        if not morsel:
            return None
        token_hash = hashlib.sha256(morsel.value.encode()).hexdigest()
        with connect() as conn:
            return conn.execute("""SELECT s.csrf_token,u.id,u.username,u.display_name,u.role
                FROM sessions s JOIN users u ON u.id=s.user_id
                WHERE s.token_hash=? AND s.expires_at>? AND u.active=1""",
                (token_hash, int(time.time()))).fetchone()

    def require(self, *roles: str, csrf: bool = False) -> sqlite3.Row | None:
        user = self.session()
        if not user:
            self.fail(HTTPStatus.UNAUTHORIZED, "Authentication required")
            return None
        if roles and user["role"] not in roles:
            self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission")
            return None
        if csrf and not hmac.compare_digest(str(user["csrf_token"]), self.headers.get("X-CSRF-Token", "")):
            self.fail(HTTPStatus.FORBIDDEN, "Invalid CSRF token")
            return None
        return user

    def audit(self, conn: sqlite3.Connection, user_id: int | None, action: str,
              description: str, asset_id: int | None = None) -> None:
        conn.execute("INSERT INTO activity_logs(user_id,action,description,asset_id) VALUES(?,?,?,?)",
                     (user_id, action, description[:1000], asset_id))

    def apply_record_entry(self, conn: sqlite3.Connection, record: dict, user: sqlite3.Row) -> None:
        """Apply an Asset Records form and its audit history in the caller's transaction."""
        kind, data = record["type"], record["data"]
        tag = self.text(data, "assetTag", 80)
        asset = conn.execute("SELECT * FROM assets WHERE tag=? COLLATE NOCASE AND archived_at IS NULL", (tag,)).fetchone()
        if kind == "asset":
            operation = self.text(data, "operation", 10)
            if operation not in {"Add", "Update"}:
                raise ValueError("Invalid asset operation")
            if operation == "Add" and asset:
                raise ValueError("Asset tag already exists; use Update to edit it")
            if operation == "Update" and not asset:
                raise ValueError("Asset tag was not found")
            category = conn.execute("SELECT id FROM categories WHERE name=? COLLATE NOCASE AND active=1", (data.get("category", ""),)).fetchone()
            location = conn.execute("SELECT id FROM locations WHERE name=? COLLATE NOCASE", (data.get("location", ""),)).fetchone()
            if not category or not location:
                raise ValueError("A valid active category and location are required")
            condition, status = data.get("condition", "Good"), data.get("status", "Available")
            if condition not in {"Good", "Under Maintenance", "Defective"} or status not in {"Available", "Assigned", "Under Maintenance", "Defective"}:
                raise ValueError("Invalid condition or status")
            active_assignment = conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL", (asset["id"],)).fetchone() if asset else None
            if active_assignment and status != "Assigned":
                raise ValueError("Active assignment prevents changing asset status")
            if status == "Assigned" and not active_assignment:
                raise ValueError("Create an assignment to mark an asset as assigned")
            cost = self.money(data.get("purchaseCost", 0))
            purchase_date = self.date_value(data.get("purchaseDate"), "purchaseDate")
            if asset and conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')", (asset["id"],)).fetchone() and status != "Under Maintenance":
                raise ValueError("Active maintenance prevents changing asset status")
            values = (tag, self.text(data,"equipmentName",120), category[0], self.text(data,"brand",120,False),
                      self.text(data,"model",120,False), self.text(data,"serialNumber",120,False), purchase_date,
                      cost, location[0], condition, status, self.text(data,"description",1000,False))
            if asset:
                conn.execute("""UPDATE assets SET tag=?,name=?,category_id=?,brand=?,model=?,serial=?,purchase_date=?,cost=?,location_id=?,condition=?,status=?,description=?,updated_at=CURRENT_TIMESTAMP WHERE id=?""", values + (asset["id"],))
            else:
                cur = conn.execute("""INSERT INTO assets(tag,name,category_id,brand,model,serial,purchase_date,cost,location_id,condition,status,description)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", values)
                asset_id = cur.lastrowid
                self.audit(conn,user["id"],"Asset created",values[1],asset_id)
                return
            self.audit(conn,user["id"],"Asset updated",values[1],asset["id"])
            return
        if not asset:
            raise ValueError("Asset tag was not found in the active inventory")
        if kind in {"assignment", "borrowing"}:
            if asset["status"] != "Available" or asset["condition"] != "Good":
                raise ValueError("Only available, working assets may be assigned")
            if conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL", (asset["id"],)).fetchone():
                raise ValueError("Asset already has an active assignment")
            if conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')", (asset["id"],)).fetchone():
                raise ValueError("Asset has active maintenance")
            borrowing = kind == "borrowing"
            assigned = self.date_value(data.get("borrowDate" if borrowing else "assignmentDate"), "assignment date", True)
            expected = self.date_value(data.get("expectedReturnDate"), "expectedReturnDate")
            if expected and expected < assigned:
                raise ValueError("Expected return cannot be before assignment")
            recipient = self.text(data,"borrower" if borrowing else "recipient",160)
            role = "Borrower" if borrowing else self.text(data,"recipientType",80)
            returned = self.date_value(data.get("actualReturnDate") if borrowing else None, "actualReturnDate")
            if returned and returned < assigned:
                raise ValueError("Actual return cannot be before assignment")
            notes = self.text(data,"borrowingNotes" if borrowing else "assignmentNotes",1000,False)
            cur = conn.execute("INSERT INTO assignments(asset_id,recipient,role,assigned_at,expected_return,returned_at,remarks,created_by) VALUES(?,?,?,?,?,?,?,?)",
                               (asset["id"],recipient,role,assigned,expected,returned,notes,user["id"]))
            if not returned:
                conn.execute("UPDATE assets SET status='Assigned',updated_at=CURRENT_TIMESTAMP WHERE id=?", (asset["id"],))
            self.audit(conn,user["id"],"Equipment assigned" if not returned else "Equipment returned",recipient,asset["id"])
            return
        if kind == "maintenance":
            reported = self.date_value(data.get("dateReported"), "dateReported", True)
            status_map = {"Pending":"Reported", "In Progress":"Under Repair", "Repaired":"Completed", "Unrepairable":"Unrepairable"}
            status = status_map.get(self.text(data,"maintenanceStatus",30))
            if not status:
                raise ValueError("Invalid maintenance status")
            problem = self.text(data,"problem",1000)
            cur = conn.execute("INSERT INTO maintenance_records(asset_id,problem,reported_at,technician,status,actions,created_by,completed_at) VALUES(?,?,?,?,?,?,?,?)",
                (asset["id"],problem,reported,self.text(data,"technician",160),"Reported",self.text(data,"repairNotes",1000,False),user["id"],None))
            if status != "Reported":
                conn.execute("UPDATE maintenance_records SET status=?,completed_at=? WHERE id=?",
                    (status, time.strftime('%Y-%m-%d') if status in {"Completed","Unrepairable"} else None, cur.lastrowid))
            if status in {"Reported","Under Inspection","Under Repair"}:
                conn.execute("UPDATE assets SET condition='Under Maintenance',status='Under Maintenance',updated_at=CURRENT_TIMESTAMP WHERE id=?", (asset["id"],))
            elif status == "Unrepairable":
                conn.execute("UPDATE assets SET condition='Defective',status='Defective',updated_at=CURRENT_TIMESTAMP WHERE id=?", (asset["id"],))
            else:
                active_assignment = conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL", (asset["id"],)).fetchone()
                conn.execute("UPDATE assets SET condition='Good',status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",
                    ('Assigned' if active_assignment else 'Available', asset["id"]))
            self.audit(conn,user["id"],"Maintenance reported",problem,asset["id"])

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/healthz":
            try:
                with connect() as conn:
                    conn.execute("SELECT 1").fetchone()
                self.reply(HTTPStatus.OK, {"status": "ok"})
            except sqlite3.Error:
                self.fail(HTTPStatus.SERVICE_UNAVAILABLE, "Database unavailable")
        elif path.startswith("/api/"):
            self.api_get(path)
        elif path.startswith("/static/"):
            self.static(path.lstrip("/"))
        elif path in ("/", "/auth.html"):
            self.static("auth.html")
        elif path == "/index.html":
            if not self.session():
                self.send_response(HTTPStatus.SEE_OTHER)
                self.send_header("Location", "/auth.html")
                self.end_headers()
            else:
                self.static(path.lstrip("/"))
        else:
            self.send_error(HTTPStatus.NOT_FOUND)

    def static(self, name: str) -> None:
        target = (ROOT / name).resolve()
        in_root_html = target.parent == ROOT and target.suffix == ".html"
        in_static_dir = target.is_relative_to(STATIC_ROOT) and target.suffix in {".css", ".js", ".svg", ".png", ".ico"}
        if not (in_root_html or in_static_dir) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        payload = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if target.suffix == ".js":
            content_type = "application/javascript; charset=utf-8"
        elif target.suffix in {".css", ".html"}:
            content_type = f"{content_type}; charset=utf-8"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(payload)

    def is_secure_cookie(self) -> bool:
        if SECURE_COOKIE_MODE == "1":
            return True
        if SECURE_COOKIE_MODE == "auto":
            proto = self.headers.get("X-Forwarded-Proto", "").split(",")[0].strip().lower()
            return proto == "https"
        return False

    def client_ip(self) -> str:
        forwarded = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
        return forwarded or self.client_address[0]

    def pagination_params(self) -> tuple[int, int] | None:
        qs = parse_qs(urlparse(self.path).query)
        if "page" not in qs and "limit" not in qs:
            return None
        try:
            page = max(1, int(qs.get("page", ["1"])[0]))
            limit = min(200, max(1, int(qs.get("limit", ["50"])[0])))
        except ValueError:
            return (1, 50)
        return (page, limit)

    def api_get(self, path: str) -> None:
        if path == "/api/session":
            user = self.session()
            if not user:
                self.fail(HTTPStatus.UNAUTHORIZED, "Authentication required")
            else:
                self.reply(200, {"id": user["id"], "username": user["username"], "name": user["display_name"],
                                 "role": user["role"], "csrf": user["csrf_token"]})
            return
        user = self.require()
        if not user:
            return
        paging = self.pagination_params()
        try:
            with connect() as conn:
                if path == "/api/assets":
                    base_sql = """FROM assets a
                        LEFT JOIN categories c ON c.id=a.category_id LEFT JOIN locations l ON l.id=a.location_id
                        WHERE a.archived_at IS NULL"""
                    if paging:
                        page, limit = paging
                        total = conn.execute(f"SELECT count(*) {base_sql}").fetchone()[0]
                        rows = conn.execute(
                            f"SELECT a.*,c.name category,l.name location {base_sql} ORDER BY a.id DESC LIMIT ? OFFSET ?",
                            (limit, (page - 1) * limit),
                        ).fetchall()
                        self.reply(200, {"items": [dict(r) for r in rows], "total": total, "page": page,
                                         "limit": limit, "pages": max(1, math.ceil(total / limit))})
                    else:
                        rows = conn.execute(f"SELECT a.*,c.name category,l.name location {base_sql} ORDER BY a.id DESC").fetchall()
                        self.reply(200, [dict(r) for r in rows])
                elif path == "/api/bootstrap":
                    assets = conn.execute("""SELECT a.*,c.name category,l.name location FROM assets a
                        LEFT JOIN categories c ON c.id=a.category_id LEFT JOIN locations l ON l.id=a.location_id
                        WHERE a.archived_at IS NULL ORDER BY a.id""").fetchall()
                    cats = conn.execute("SELECT * FROM categories ORDER BY name").fetchall()
                    locs = conn.execute("SELECT * FROM locations ORDER BY name").fetchall()
                    assignments = conn.execute("""SELECT x.*,a.tag,a.name asset_name FROM assignments x
                        JOIN assets a ON a.id=x.asset_id ORDER BY x.id DESC""").fetchall()
                    maintenance = conn.execute("""SELECT x.*,a.tag,a.name asset_name,
                        u.display_name reporter_name,u.username reporter_username,u.role reporter_role
                        FROM maintenance_records x
                        JOIN assets a ON a.id=x.asset_id
                        LEFT JOIN users u ON u.id=x.created_by
                        ORDER BY x.id DESC""").fetchall()
                    activity = conn.execute("""SELECT x.*,a.tag,a.name asset_name,u.display_name FROM activity_logs x
                        LEFT JOIN assets a ON a.id=x.asset_id LEFT JOIN users u ON u.id=x.user_id
                        WHERE (?='Administrator' OR x.user_id=?) ORDER BY x.id DESC LIMIT 500""",
                        (user["role"], user["id"])).fetchall()
                    users = conn.execute("""SELECT id,username,display_name,role,active FROM users
                        WHERE (?='Administrator' OR id=? OR (?='Instructor' AND role='Laboratory Technician' AND active=1))
                        ORDER BY display_name""",
                        (user["role"], user["id"], user["role"])).fetchall()
                    self.reply(200, {"assets":[dict(r) for r in assets], "categories":[dict(r) for r in cats],
                        "locations":[dict(r) for r in locs], "assignments":[dict(r) for r in assignments],
                        "maintenance":[dict(r) for r in maintenance], "activity":[dict(r) for r in activity],
                        "users":[dict(r) for r in users]})
                elif path == "/api/categories":
                    self.reply(200, [dict(r) for r in conn.execute("SELECT * FROM categories ORDER BY name")])
                elif path == "/api/locations":
                    self.reply(200, [dict(r) for r in conn.execute("SELECT * FROM locations ORDER BY name")])
                elif path in ("/api/assignments", "/api/maintenance", "/api/activity"):
                    table = {"/api/assignments": "assignments", "/api/maintenance": "maintenance_records", "/api/activity": "activity_logs"}[path]
                    if path == "/api/activity" and user["role"] != "Administrator":
                        self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission")
                        return
                    if paging:
                        page, limit = paging
                        total = conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                        rows = conn.execute(f"SELECT * FROM {table} ORDER BY id DESC LIMIT ? OFFSET ?",
                                            (limit, (page - 1) * limit)).fetchall()
                        self.reply(200, {"items": [dict(r) for r in rows], "total": total, "page": page,
                                         "limit": limit, "pages": max(1, math.ceil(total / limit))})
                    else:
                        rows = conn.execute(f"SELECT * FROM {table} ORDER BY id DESC LIMIT 1000").fetchall()
                        self.reply(200, [dict(r) for r in rows])
                elif path == "/api/record-history":
                    rows = conn.execute("""SELECT legacy_id,type,payload,reason,created_at FROM record_history
                        WHERE archived_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 5000""").fetchall()
                    self.reply(200, [{"id": r["legacy_id"], "type": r["type"], "data": json.loads(r["payload"]),
                                      "reason": r["reason"], "createdAt": r["created_at"]} for r in rows])
                elif path == "/api/reports/summary":
                    self.reply(200, {
                        "total": conn.execute("SELECT count(*) FROM assets WHERE archived_at IS NULL").fetchone()[0],
                        "available": conn.execute("SELECT count(*) FROM assets WHERE status='Available' AND archived_at IS NULL").fetchone()[0],
                        "assigned": conn.execute("SELECT count(*) FROM assets WHERE status='Assigned' AND archived_at IS NULL").fetchone()[0],
                        "maintenance": conn.execute("SELECT count(*) FROM assets WHERE status='Under Maintenance' AND archived_at IS NULL").fetchone()[0],
                        "defective": conn.execute("SELECT count(*) FROM assets WHERE status='Defective' AND archived_at IS NULL").fetchone()[0]})
                else:
                    self.fail(HTTPStatus.NOT_FOUND, "API endpoint not found")
        except sqlite3.Error:
            self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            data = self.body()
        except ValueError as exc:
            self.fail(HTTPStatus.BAD_REQUEST, str(exc))
            return
        if path == "/api/login":
            ip = self.client_ip()
            now = time.time()
            with _LOGIN_LOCK:
                recent = [t for t in _LOGIN_FAILURES.get(ip, []) if now - t < LOGIN_WINDOW_SECONDS]
                _LOGIN_FAILURES[ip] = recent
                if len(recent) >= LOGIN_MAX_ATTEMPTS:
                    self.fail(HTTPStatus.TOO_MANY_REQUESTS, "Too many failed login attempts. Please wait a few minutes.")
                    return
            username, password = str(data.get("username", "")).strip(), str(data.get("password", ""))
            with connect() as conn:
                row = conn.execute("SELECT * FROM users WHERE username=? AND active=1", (username,)).fetchone()
                if not row or not password_matches(password, row["password_hash"]):
                    with _LOGIN_LOCK:
                        _LOGIN_FAILURES.setdefault(ip, []).append(now)
                    self.fail(HTTPStatus.UNAUTHORIZED, "Invalid username or password")
                    return
                with _LOGIN_LOCK:
                    _LOGIN_FAILURES.pop(ip, None)
                now_int = int(time.time())
                conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_int,))
                token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
                conn.execute("INSERT INTO sessions(token_hash,user_id,csrf_token,expires_at) VALUES(?,?,?,?)",
                             (hashlib.sha256(token.encode()).hexdigest(), row["id"], csrf, now_int + SESSION_SECONDS))
                self.audit(conn, row["id"], "Login", f"{row['username']} signed in")
            cookie = f"clams_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={SESSION_SECONDS}" + ("; Secure" if self.is_secure_cookie() else "")
            self.reply(200, {"id": row["id"], "username": row["username"], "name": row["display_name"], "role": row["role"], "csrf": csrf}, {"Set-Cookie": cookie})
            return
        if path == "/api/change-password":
            user = self.require(csrf=True)
            if not user:
                return
            current_pw = str(data.get("current_password", ""))
            new_pw = str(data.get("new_password", ""))
            if len(new_pw) < 8:
                self.fail(HTTPStatus.BAD_REQUEST, "New password must contain at least 8 characters")
                return
            with connect() as conn:
                row = conn.execute("SELECT password_hash FROM users WHERE id=? AND active=1", (user["id"],)).fetchone()
                if not row or not password_matches(current_pw, row["password_hash"]):
                    self.fail(HTTPStatus.UNAUTHORIZED, "Current password is incorrect")
                    return
                conn.execute("UPDATE users SET password_hash=? WHERE id=?", (hash_password(new_pw), user["id"]))
                self.audit(conn, user["id"], "Password changed", f"{user['username']} updated their password")
            self.reply(200, {"ok": True})
            return
        if path == "/api/profile":
            user = self.require(csrf=True)
            if not user:
                return
            try:
                display_name = self.text(data, "display_name", 120)
                username = self.text(data, "username", 80) if "username" in data else str(user["username"])
            except ValueError as exc:
                self.fail(HTTPStatus.BAD_REQUEST, str(exc))
                return
            try:
                with connect() as conn:
                    conn.execute("UPDATE users SET username=?,display_name=? WHERE id=?", (username, display_name, user["id"]))
                    self.audit(conn, user["id"], "Profile updated", f"{username} updated profile ({display_name})")
            except sqlite3.IntegrityError:
                self.fail(HTTPStatus.CONFLICT, "Username is already taken")
                return
            self.reply(200, {"ok": True, "username": username, "display_name": display_name})
            return
        if path.startswith("/api/maintenance/") and path.endswith("/forward"):
            user = self.require("Administrator", "Instructor", csrf=True)
            if not user:
                return
            try:
                ident = int(path.split("/")[3])
                technician = self.text(data, "technician", 160)
                notes = self.text(data, "notes", 1000, False)
                with connect() as conn:
                    row = conn.execute("SELECT asset_id,actions,status FROM maintenance_records WHERE id=?", (ident,)).fetchone()
                    if not row:
                        raise ValueError("Maintenance record not found")
                    if row["status"] in ("Completed", "Unrepairable"):
                        raise ValueError("Closed maintenance records cannot be forwarded")
                    prefix = f"[Forwarded by {user['role']} {user['display_name']}]"
                    combined = f"{prefix} {notes}".strip() if notes else prefix
                    if row["actions"]:
                        combined = f"{row['actions']}\n{combined}"
                    conn.execute(
                        "UPDATE maintenance_records SET technician=?,status='Under Inspection',actions=? WHERE id=?",
                        (technician, combined[:1000], ident),
                    )
                    conn.execute(
                        "UPDATE assets SET status='Under Maintenance',condition='Under Maintenance',updated_at=CURRENT_TIMESTAMP WHERE id=? AND condition<>'Defective'",
                        (row["asset_id"],),
                    )
                    self.audit(conn, user["id"], "Maintenance forwarded", f"Forwarded ticket {ident} to {technician}", row["asset_id"])
                self.reply(200, {"ok": True})
            except (ValueError, TypeError, sqlite3.IntegrityError) as exc:
                self.fail(HTTPStatus.BAD_REQUEST, str(exc)[:250])
            except sqlite3.Error:
                self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")
            return
        if path == "/api/maintenance":
            user = self.require(csrf=True)
            if not user:
                return
            try:
                self.mutate(path, data, user)
            except (ValueError, TypeError, OverflowError, sqlite3.IntegrityError) as exc:
                self.fail(HTTPStatus.CONFLICT if isinstance(exc, sqlite3.IntegrityError) else HTTPStatus.BAD_REQUEST, str(exc)[:250])
            except sqlite3.Error:
                self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")
            return
        if path in ("/api/assignments",) or (path.startswith("/api/assignments/") and path.endswith("/return")):
            user = self.require("Administrator", "Laboratory Technician", "Instructor", csrf=True)
            if not user:
                return
            try:
                self.mutate(path, data, user)
            except (ValueError, TypeError, OverflowError, sqlite3.IntegrityError) as exc:
                self.fail(HTTPStatus.CONFLICT if isinstance(exc, sqlite3.IntegrityError) else HTTPStatus.BAD_REQUEST, str(exc)[:250])
            except sqlite3.Error:
                self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")
            return
        user = self.require("Administrator", "Laboratory Technician", csrf=True)
        if not user:
            return
        if path == "/api/record-history":
            apply_changes = data.get("apply") is True
            raw_records = data.get("records")
            rows: list[dict] = raw_records if isinstance(raw_records, list) else ([] if "dashboard" in data else [data])
            if len(rows) > 500:
                self.fail(HTTPStatus.BAD_REQUEST, "At most 500 records may be submitted at once")
                return
            try:
                rows = sorted(rows, key=lambda item: str(item.get("createdAt", "")) if isinstance(item, dict) else "")
                with connect() as conn:
                    inserted = 0
                    existing_tags = {r[0].casefold() for r in conn.execute("SELECT tag FROM assets")}
                    imported_tags: set[str] = set()
                    dashboard = data.get("dashboard")
                    if isinstance(dashboard, dict):
                        limits = {"categories":200, "locations":200, "assets":2000, "assignments":5000, "loans":5000, "maintenance":5000}
                        imported = {}
                        for key, maximum in limits.items():
                            value = dashboard.get(key, [])
                            if not isinstance(value, list):
                                raise ValueError(f"Dashboard {key} must be a list")
                            imported[key] = value[:maximum]
                        for category in imported["categories"]:
                            if isinstance(category, dict) and category.get("name"):
                                conn.execute("INSERT OR IGNORE INTO categories(name,active) VALUES(?,?)",
                                             (str(category["name"])[:80], int(bool(category.get("active", True)))))
                        for location in imported["locations"]:
                            if isinstance(location, dict) and location.get("name"):
                                conn.execute("INSERT OR IGNORE INTO locations(name,description) VALUES(?,?)",
                                             (str(location["name"])[:100], str(location.get("description", ""))[:500]))
                        for asset in imported["assets"]:
                            if not isinstance(asset, dict) or not asset.get("tag") or not asset.get("name"):
                                continue
                            category = conn.execute("SELECT id FROM categories WHERE name=? COLLATE NOCASE",
                                                    (str(asset.get("category", "")),)).fetchone()
                            location = conn.execute("SELECT id FROM locations WHERE name=? COLLATE NOCASE",
                                                    (str(asset.get("location", "")),)).fetchone()
                            if not category or not location:
                                continue
                            if asset.get("condition", "Good") not in {"Good", "Under Maintenance", "Defective"}:
                                continue
                            if asset.get("status", "Available") not in {"Available", "Assigned", "Under Maintenance", "Defective"}:
                                continue
                            conn.execute("""INSERT OR IGNORE INTO assets
                                (tag,name,category_id,brand,model,serial,purchase_date,cost,location_id,condition,status,description)
                                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (str(asset["tag"])[:80], str(asset["name"])[:120],
                                category[0], str(asset.get("brand", ""))[:120], str(asset.get("model", ""))[:120],
                                str(asset.get("serial", ""))[:120], asset.get("purchaseDate") or None,
                                self.money(asset.get("cost", 0)), location[0], asset.get("condition", "Good"),
                                asset.get("status", "Available"), str(asset.get("description", ""))[:1000]))
                        for assignment in imported["assignments"]:
                            if not isinstance(assignment, dict) or not assignment.get("tag") or not assignment.get("date"):
                                continue
                            asset_row = conn.execute("SELECT id FROM assets WHERE tag=? COLLATE NOCASE", (str(assignment["tag"]),)).fetchone()
                            if not asset_row:
                                continue
                            recipient = str(assignment.get("recipient", "Imported record"))[:160]
                            role = str(assignment.get("role", "Legacy"))[:80]
                            assigned_at = self.date_value(assignment.get("date"), "assignment date", True)
                            expected_return = self.date_value(assignment.get("returnDate"), "expected return")
                            returned_at = self.date_value(assignment.get("returned"), "return date")
                            if expected_return and expected_return < assigned_at or returned_at and returned_at < assigned_at:
                                raise ValueError("Imported assignment dates are inconsistent")
                            cur = conn.execute("""INSERT INTO assignments(asset_id,recipient,role,assigned_at,expected_return,returned_at,remarks,created_by)
                                SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM assignments WHERE asset_id=?
                                AND recipient=? AND assigned_at=? AND COALESCE(returned_at,'')=COALESCE(?,''))
                                AND (? IS NOT NULL OR NOT EXISTS (SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL))""",
                                (asset_row[0], recipient, role, assigned_at, expected_return, returned_at,
                                 str(assignment.get("notes", ""))[:1000], user["id"], asset_row[0], recipient, assigned_at, returned_at,
                                 returned_at, asset_row[0]))
                            if cur.rowcount and not returned_at:
                                conn.execute("UPDATE assets SET status='Assigned' WHERE id=? AND status='Available'", (asset_row[0],))
                        for loan in imported["loans"]:
                            if not isinstance(loan, dict) or not loan.get("tag") or not loan.get("borrowDate"):
                                continue
                            asset_row = conn.execute("SELECT id FROM assets WHERE tag=? COLLATE NOCASE", (str(loan["tag"]),)).fetchone()
                            if not asset_row:
                                continue
                            assigned_at = self.date_value(loan.get("borrowDate"), "borrow date", True)
                            recipient = str(loan.get("borrower", "Imported borrower"))[:160]
                            expected_return = self.date_value(loan.get("dueDate"), "expected return")
                            returned_at = self.date_value(loan.get("returned"), "return date")
                            if expected_return and expected_return < assigned_at or returned_at and returned_at < assigned_at:
                                raise ValueError("Imported loan dates are inconsistent")
                            conn.execute("""INSERT INTO assignments(asset_id,recipient,role,assigned_at,expected_return,returned_at,remarks,created_by)
                                SELECT ?,?,'Borrower',?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM assignments WHERE asset_id=?
                                AND recipient=? AND assigned_at=? AND COALESCE(returned_at,'')=COALESCE(?,''))
                                AND (? IS NOT NULL OR NOT EXISTS (SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL))""",
                                (asset_row[0], recipient, assigned_at, expected_return, returned_at,
                                 str(loan.get("notes", ""))[:1000], user["id"], asset_row[0], recipient, assigned_at, returned_at,
                                 returned_at, asset_row[0]))
                        maintenance_status = {"Pending":"Reported", "In Progress":"Under Repair", "Under Inspection":"Under Inspection",
                                             "Under Repair":"Under Repair", "Completed":"Completed", "Repaired":"Completed", "Unrepairable":"Unrepairable"}
                        for item in imported["maintenance"]:
                            if not isinstance(item, dict) or not item.get("tag") or not item.get("problem") or not item.get("date"):
                                continue
                            reported_at = self.date_value(item.get("date"), "maintenance date", True)
                            asset_row = conn.execute("SELECT id FROM assets WHERE tag=? COLLATE NOCASE", (str(item["tag"]),)).fetchone()
                            status = maintenance_status.get(str(item.get("status", "Pending")), "Reported")
                            if not asset_row:
                                continue
                            cur = conn.execute("""INSERT INTO maintenance_records(asset_id,problem,reported_at,technician,status,actions,created_by,completed_at)
                                SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM maintenance_records WHERE asset_id=? AND problem=? AND reported_at=?)""",
                                (asset_row[0], str(item["problem"])[:1000], reported_at, str(item.get("technician", "Imported"))[:160],
                                 status, str(item.get("notes", ""))[:1000], user["id"], self.date_value(item.get("completed"), "completed date"),
                                 asset_row[0], str(item["problem"])[:1000], reported_at))
                            if cur.rowcount:
                                if status in {"Reported", "Under Inspection", "Under Repair"}:
                                    conn.execute("UPDATE assets SET condition='Under Maintenance',status='Under Maintenance' WHERE id=?", (asset_row[0],))
                                elif status == "Unrepairable":
                                    conn.execute("UPDATE assets SET condition='Defective',status='Defective' WHERE id=?", (asset_row[0],))
                    for record in rows:
                        if not isinstance(record, dict):
                            raise ValueError("Each record must be an object")
                        legacy_id = self.text(record, "id", 100)
                        record_type = self.text(record, "type", 20)
                        if record_type not in {"asset", "assignment", "borrowing", "maintenance"}:
                            raise ValueError("Invalid record type")
                        payload = record.get("data")
                        if not isinstance(payload, dict):
                            raise ValueError("Record data must be an object")
                        reason = self.text(record, "reason", 500)
                        created_at = self.text(record, "createdAt", 40)
                        cur = conn.execute("""INSERT OR IGNORE INTO record_history
                            (legacy_id,type,payload,reason,created_by,created_at) VALUES(?,?,?,?,?,?)""",
                            (legacy_id, record_type, json.dumps(payload, ensure_ascii=False), reason,
                             user["id"], created_at))
                        inserted += cur.rowcount
                        if cur.rowcount:
                            if apply_changes:
                                self.apply_record_entry(conn, record, user)
                                continue
                            payload = record["data"]
                            tag = str(payload.get("assetTag") or payload.get("tag") or "").strip()
                            asset_row = conn.execute("SELECT id FROM assets WHERE tag=? COLLATE NOCASE", (tag,)).fetchone() if tag else None
                            if record_type == "asset" and tag and tag.casefold() not in existing_tags:
                                category = conn.execute("SELECT id FROM categories WHERE name=? COLLATE NOCASE", (str(payload.get("category", "")),)).fetchone()
                                location = conn.execute("SELECT id FROM locations WHERE name=? COLLATE NOCASE", (str(payload.get("location", "")),)).fetchone()
                                condition, status = payload.get("condition", "Good"), payload.get("status", "Available")
                                if category and location and condition in {"Good", "Under Maintenance", "Defective"} and status in {"Available", "Assigned", "Under Maintenance", "Defective"}:
                                    values = (str(payload.get("equipmentName", "Imported asset"))[:120], category[0],
                                        str(payload.get("brand", ""))[:120], str(payload.get("model", ""))[:120],
                                        str(payload.get("serialNumber", ""))[:120], self.date_value(payload.get("purchaseDate"), "purchaseDate"),
                                        self.money(payload.get("purchaseCost", 0)), location[0], condition, status,
                                        str(payload.get("description", ""))[:1000], tag[:80])
                                    if tag.casefold() in imported_tags and asset_row:
                                        conn.execute("""UPDATE assets SET name=?,category_id=?,brand=?,model=?,serial=?,purchase_date=?,cost=?,location_id=?,condition=?,status=?,description=?,updated_at=CURRENT_TIMESTAMP WHERE id=?""", values[:-1] + (asset_row[0],))
                                    else:
                                        conn.execute("""INSERT OR IGNORE INTO assets(tag,name,category_id,brand,model,serial,purchase_date,cost,location_id,condition,status,description)
                                            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (tag[:80],) + values[:-1])
                                        asset_row = conn.execute("SELECT id FROM assets WHERE tag=? COLLATE NOCASE", (tag,)).fetchone()
                                        imported_tags.add(tag.casefold())
                            elif record_type in {"assignment", "borrowing"} and asset_row:
                                assigned = payload.get("assignmentDate") if record_type == "assignment" else payload.get("borrowDate")
                                recipient = payload.get("recipient") if record_type == "assignment" else payload.get("borrower")
                                role = payload.get("recipientType", "Legacy") if record_type == "assignment" else "Borrower"
                                expected = self.date_value(payload.get("expectedReturnDate"), "expectedReturnDate")
                                returned = self.date_value(payload.get("actualReturnDate") if record_type == "borrowing" else None, "actualReturnDate")
                                if assigned:
                                    assigned = self.date_value(assigned, "assignment date", True)
                                if expected and assigned and expected < assigned or returned and assigned and returned < assigned:
                                    raise ValueError("Imported assignment dates are inconsistent")
                                if assigned and recipient and not conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND recipient=? AND assigned_at=?", (asset_row[0], str(recipient)[:160], assigned)).fetchone():
                                    if returned or not conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL", (asset_row[0],)).fetchone():
                                        cur = conn.execute("INSERT INTO assignments(asset_id,recipient,role,assigned_at,expected_return,returned_at,remarks,created_by) VALUES(?,?,?,?,?,?,?,?)",
                                            (asset_row[0], str(recipient)[:160], str(role)[:80], assigned, expected, returned,
                                             str(payload.get("assignmentNotes", payload.get("borrowingNotes", "")))[:1000], user["id"]))
                                        if cur.rowcount and not returned:
                                            conn.execute("UPDATE assets SET status='Assigned' WHERE id=? AND status='Available'", (asset_row[0],))
                            elif record_type == "maintenance" and asset_row:
                                reported = self.date_value(payload.get("dateReported"), "dateReported")
                                problem = payload.get("problem")
                                statuses = {"Pending":"Reported", "In Progress":"Under Repair", "Repaired":"Completed", "Unrepairable":"Unrepairable", "Under Inspection":"Under Inspection", "Under Repair":"Under Repair"}
                                status = statuses.get(str(payload.get("maintenanceStatus", "Pending")), "Reported")
                                if reported and problem and not conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND problem=? AND reported_at=?", (asset_row[0], str(problem)[:1000], reported)).fetchone():
                                    cur = conn.execute("INSERT INTO maintenance_records(asset_id,problem,reported_at,technician,status,actions,created_by,completed_at) VALUES(?,?,?,?,?,?,?,?)",
                                        (asset_row[0], str(problem)[:1000], reported, str(payload.get("technician", "Imported"))[:160], status,
                                         str(payload.get("repairNotes", ""))[:1000], user["id"], self.date_value(payload.get("completedAt"), "completedAt")))
                                    if cur.rowcount and status in {"Reported", "Under Inspection", "Under Repair"}:
                                        conn.execute("UPDATE assets SET condition='Under Maintenance',status='Under Maintenance' WHERE id=?", (asset_row[0],))
                                    elif cur.rowcount and status == "Unrepairable":
                                        conn.execute("UPDATE assets SET condition='Defective',status='Defective' WHERE id=?", (asset_row[0],))
                    if inserted:
                        if not apply_changes:
                            self.audit(conn, user["id"], "Asset Records imported", f"Imported {inserted} history record(s)")
                self.reply(HTTPStatus.OK, {"inserted": inserted, "received": len(rows)})
            except (ValueError, TypeError, OverflowError, sqlite3.IntegrityError) as exc:
                self.fail(HTTPStatus.BAD_REQUEST, str(exc)[:250])
            except sqlite3.Error:
                self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")
            return
        try:
            self.mutate(path, data, user)
        except (ValueError, TypeError, OverflowError, sqlite3.IntegrityError) as exc:
            self.fail(HTTPStatus.CONFLICT if isinstance(exc, sqlite3.IntegrityError) else HTTPStatus.BAD_REQUEST, str(exc)[:250])
        except sqlite3.Error:
            self.fail(HTTPStatus.INTERNAL_SERVER_ERROR, "Database operation failed")

    def do_PUT(self) -> None:
        try:
            data = self.body()
        except ValueError as exc:
            self.fail(400, str(exc)); return
        user = self.require("Administrator", "Laboratory Technician", csrf=True)
        if user:
            try:
                self.mutate(urlparse(self.path).path, data, user, method="PUT")
            except (ValueError, TypeError, OverflowError, sqlite3.IntegrityError) as exc:
                self.fail(409 if isinstance(exc, sqlite3.IntegrityError) else 400, str(exc)[:250])
            except sqlite3.Error:
                self.fail(500, "Database operation failed")

    def do_DELETE(self) -> None:
        user = self.require("Administrator", csrf=True)
        if not user:
            return
        parts = urlparse(self.path).path.strip("/").split("/")
        try:
            with connect() as conn:
                if len(parts) == 3 and parts[:2] == ["api", "categories"]:
                    cur = conn.execute("UPDATE categories SET active=0 WHERE id=?", (int(parts[2]),))
                    if not cur.rowcount:
                        self.fail(404, "Category not found"); return
                    self.audit(conn, user["id"], "Category archived", f"Category id {parts[2]}")
                elif len(parts) == 3 and parts[:2] == ["api", "assets"]:
                    cur = conn.execute("UPDATE assets SET archived_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND archived_at IS NULL", (int(parts[2]),))
                    if not cur.rowcount:
                        self.fail(404, "Asset not found"); return
                    self.audit(conn, user["id"], "Asset archived", f"Asset id {parts[2]}", int(parts[2]))
                elif len(parts) == 3 and parts[:2] == ["api", "locations"]:
                    cur = conn.execute("DELETE FROM locations WHERE id=?", (int(parts[2]),))
                    if not cur.rowcount:
                        self.fail(404, "Location not found"); return
                    self.audit(conn, user["id"], "Location deleted", f"Location id {parts[2]}")
                elif len(parts) == 3 and parts[:2] == ["api", "record-history"]:
                    legacy_id = unquote(parts[2])
                    cur = conn.execute("UPDATE record_history SET archived_at=CURRENT_TIMESTAMP WHERE legacy_id=? AND archived_at IS NULL", (legacy_id,))
                    if not cur.rowcount:
                        self.fail(404, "History record not found"); return
                    self.audit(conn, user["id"], "Asset record archived", legacy_id)
                else:
                    self.fail(404, "API endpoint not found"); return
            self.reply(200, {"ok": True})
        except sqlite3.IntegrityError:
            self.fail(409, "Record is referenced by existing history or assets")
        except (ValueError, sqlite3.Error):
            self.fail(400, "Invalid record identifier or database operation")

    def do_PATCH(self) -> None:
        path = urlparse(self.path).path
        user = self.require(csrf=True)
        if not user:
            return
        jar = SimpleCookie(self.headers.get("Cookie", "")); morsel = jar.get("clams_session")
        if path != "/api/logout":
            self.fail(404, "API endpoint not found"); return
        with connect() as conn:
            if morsel:
                conn.execute("DELETE FROM sessions WHERE token_hash=?", (hashlib.sha256(morsel.value.encode()).hexdigest(),))
            self.audit(conn, user["id"], "Logout", f"{user['username']} signed out")
        expired = "clams_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0" + ("; Secure" if self.is_secure_cookie() else "")
        self.reply(200, {"ok": True}, {"Set-Cookie": expired})

    @staticmethod
    def text(data: dict, field: str, maximum: int = 500, required: bool = True) -> str:
        value = str(data.get(field, "")).strip()
        if required and not value:
            raise ValueError(f"{field} is required")
        if len(value) > maximum:
            raise ValueError(f"{field} is too long")
        return value

    @overload
    @staticmethod
    def date_value(value: object, field: str, required: Literal[True]) -> str: ...

    @overload
    @staticmethod
    def date_value(value: object, field: str, required: Literal[False] = False) -> str | None: ...

    @staticmethod
    def date_value(value: object, field: str, required: bool = False) -> str | None:
        text = str(value or "").strip()
        if not text and not required:
            return None
        try:
            date.fromisoformat(text)
        except ValueError:
            raise ValueError(f"{field} must be a valid YYYY-MM-DD date")
        return text

    @staticmethod
    def money(value: object) -> float:
        raw = 0 if value is None or value == "" else value
        if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
            raise ValueError("cost must be a non-negative number")
        try:
            amount = float(raw)
        except (TypeError, ValueError):
            raise ValueError("cost must be a non-negative number")
        if not math.isfinite(amount) or amount < 0:
            raise ValueError("cost must be a non-negative number")
        return amount

    def mutate(self, path: str, data: dict, user: sqlite3.Row, method: str = "POST") -> None:
        with connect() as conn:
            if path == "/api/categories":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                name = self.text(data, "name", 80)
                cur = conn.execute("INSERT INTO categories(name) VALUES(?)", (name,))
                self.audit(conn, user["id"], "Category added", name)
                self.reply(201, {"id": cur.lastrowid}); return
            if path.startswith("/api/categories/") and method == "PUT":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                ident = int(path.rsplit("/", 1)[1]); name = self.text(data, "name", 80)
                active = int(bool(data.get("active", True)))
                cur = conn.execute("UPDATE categories SET name=?,active=? WHERE id=?", (name, active, ident))
                if not cur.rowcount: raise ValueError("Category not found")
                self.audit(conn, user["id"], "Category updated", name)
                self.reply(200, {"ok": True}); return
            if path == "/api/locations":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                name, desc = self.text(data, "name", 100), self.text(data, "description", 500, False)
                cur = conn.execute("INSERT INTO locations(name,description) VALUES(?,?)", (name, desc))
                self.audit(conn, user["id"], "Location added", name)
                self.reply(201, {"id": cur.lastrowid}); return
            if path.startswith("/api/locations/") and method == "PUT":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                ident = int(path.rsplit("/", 1)[1]); name, desc = self.text(data, "name", 100), self.text(data, "description", 500, False)
                cur = conn.execute("UPDATE locations SET name=?,description=? WHERE id=?", (name, desc, ident))
                if not cur.rowcount: raise ValueError("Location not found")
                self.audit(conn, user["id"], "Location updated", name)
                self.reply(200, {"ok": True}); return
            if path == "/api/users":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                username = self.text(data, "username", 80)
                display_name = self.text(data, "display_name", 120)
                role = self.text(data, "role", 40)
                password = str(data.get("password", ""))
                if role not in ROLES:
                    raise ValueError("Invalid user role")
                if len(password) < 8:
                    raise ValueError("Password must contain at least 8 characters")
                cur = conn.execute("INSERT INTO users(username,display_name,password_hash,role) VALUES(?,?,?,?)",
                                   (username, display_name, hash_password(password), role))
                self.audit(conn, user["id"], "User created", f"{username} ({role})")
                self.reply(201, {"id": cur.lastrowid}); return
            if path.startswith("/api/users/") and method == "PUT":
                if user["role"] != "Administrator":
                    self.fail(HTTPStatus.FORBIDDEN, "Insufficient permission"); return
                ident = int(path.rsplit("/", 1)[1])
                display_name = self.text(data, "display_name", 120)
                username = self.text(data, "username", 80) if "username" in data else None
                role = self.text(data, "role", 40)
                active = int(bool(data.get("active", True)))
                if role not in ROLES:
                    raise ValueError("Invalid user role")
                if ident == user["id"] and not active:
                    raise ValueError("You cannot deactivate your own account")
                password = str(data.get("password", "") or "")
                sets = ["display_name=?", "role=?", "active=?"]
                params: list[object] = [display_name, role, active]
                if username is not None:
                    sets.append("username=?")
                    params.append(username)
                if password:
                    if len(password) < 8:
                        raise ValueError("Password must contain at least 8 characters")
                    sets.append("password_hash=?")
                    params.append(hash_password(password))
                params.append(ident)
                cur = conn.execute(f"UPDATE users SET {','.join(sets)} WHERE id=?", params)
                if not cur.rowcount:
                    raise ValueError("User not found")
                if not active:
                    conn.execute("DELETE FROM sessions WHERE user_id=?", (ident,))
                self.audit(conn, user["id"], "User updated", f"User id {ident} ({role})")
                self.reply(200, {"ok": True}); return
            if path == "/api/assets":
                tag, name = self.text(data, "tag", 80), self.text(data, "name", 120)
                cat = conn.execute("SELECT id FROM categories WHERE name=? COLLATE NOCASE AND active=1", (data.get("category", ""),)).fetchone()
                loc = conn.execute("SELECT id FROM locations WHERE name=? COLLATE NOCASE", (data.get("location", ""),)).fetchone()
                if not cat or not loc: raise ValueError("A valid active category and location are required")
                condition, status = data.get("condition", "Good"), data.get("status", "Available")
                if condition not in {"Good", "Under Maintenance", "Defective"} or status not in {"Available", "Assigned", "Under Maintenance", "Defective"}:
                    raise ValueError("Invalid condition or status")
                if status == "Assigned": raise ValueError("Create an assignment to mark an asset as assigned")
                purchase_date = self.date_value(data.get("purchase_date"), "purchase_date")
                cost = self.money(data.get("cost", 0))
                cur = conn.execute("""INSERT INTO assets(tag,name,category_id,brand,model,serial,purchase_date,cost,location_id,condition,status,description)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (tag,name,cat[0],self.text(data,"brand",120,False),self.text(data,"model",120,False),
                    self.text(data,"serial",120,False),purchase_date,cost,loc[0],condition,status,self.text(data,"description",1000,False)))
                self.audit(conn, user["id"], "Asset created", name, cur.lastrowid)
                self.reply(201, {"id": cur.lastrowid}); return
            if path.startswith("/api/assets/") and method == "PUT":
                ident = int(path.rsplit("/", 1)[1]); tag, name = self.text(data,"tag",80), self.text(data,"name",120)
                cat = conn.execute("SELECT id FROM categories WHERE name=? COLLATE NOCASE AND active=1", (data.get("category",""),)).fetchone()
                loc = conn.execute("SELECT id FROM locations WHERE name=? COLLATE NOCASE", (data.get("location",""),)).fetchone()
                if not cat or not loc: raise ValueError("A valid active category and location are required")
                condition, status = data.get("condition","Good"), data.get("status","Available")
                if condition not in {"Good", "Under Maintenance", "Defective"} or status not in {"Available", "Assigned", "Under Maintenance", "Defective"}:
                    raise ValueError("Invalid condition or status")
                active_assignment = conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL", (ident,)).fetchone()
                if active_assignment and status != "Assigned": raise ValueError("Active assignment prevents changing asset status")
                if status == "Assigned" and not active_assignment: raise ValueError("Create an assignment to mark an asset as assigned")
                active_maintenance = conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')", (ident,)).fetchone()
                if active_maintenance and status != "Under Maintenance": raise ValueError("Active maintenance prevents changing asset status")
                purchase_date = self.date_value(data.get("purchase_date"), "purchase_date")
                cost = self.money(data.get("cost", 0))
                cur = conn.execute("""UPDATE assets SET tag=?,name=?,category_id=?,brand=?,model=?,serial=?,purchase_date=?,cost=?,location_id=?,condition=?,status=?,description=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND archived_at IS NULL""",
                    (tag,name,cat[0],self.text(data,"brand",120,False),self.text(data,"model",120,False),self.text(data,"serial",120,False),purchase_date,cost,loc[0],condition,status,self.text(data,"description",1000,False),ident))
                if not cur.rowcount: raise ValueError("Asset not found")
                self.audit(conn,user["id"],"Asset updated",name,ident); self.reply(200,{"ok":True}); return
            if path == "/api/assignments":
                asset_id = int(data.get("asset_id",0)); asset=conn.execute("SELECT * FROM assets WHERE id=? AND archived_at IS NULL",(asset_id,)).fetchone()
                if not asset or asset["status"]!="Available" or asset["condition"]!="Good": raise ValueError("Only available, working assets may be assigned")
                if conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')",(asset_id,)).fetchone(): raise ValueError("Asset has active maintenance")
                assigned_at = self.date_value(data.get("assigned_at"), "assigned_at", True)
                expected_return = self.date_value(data.get("expected_return"), "expected_return")
                if expected_return and expected_return < assigned_at: raise ValueError("expected_return cannot be before assigned_at")
                cur=conn.execute("INSERT INTO assignments(asset_id,recipient,role,assigned_at,expected_return,remarks,created_by) VALUES(?,?,?,?,?,?,?)",(asset_id,self.text(data,"recipient",160),self.text(data,"role",80),assigned_at,expected_return,self.text(data,"remarks",1000,False),user["id"]))
                conn.execute("UPDATE assets SET status='Assigned',updated_at=CURRENT_TIMESTAMP WHERE id=?",(asset_id,));self.audit(conn,user["id"],"Equipment assigned",f"Assigned to {data['recipient']}",asset_id);self.reply(201,{"id":cur.lastrowid});return
            if path.startswith("/api/assignments/") and path.endswith("/return"):
                ident=int(path.split("/")[3]); row=conn.execute("SELECT * FROM assignments WHERE id=? AND returned_at IS NULL",(ident,)).fetchone()
                if not row: raise ValueError("Active assignment not found")
                returned_at = self.date_value(data.get("returned_at"), "returned_at", True)
                if returned_at < row["assigned_at"]: raise ValueError("returned_at cannot be before assigned_at")
                conn.execute("UPDATE assignments SET returned_at=? WHERE id=?",(returned_at,ident))
                asset_id=row["asset_id"]; defect=conn.execute("SELECT condition FROM assets WHERE id=?",(asset_id,)).fetchone()[0]=='Defective'
                maint=conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')",(asset_id,)).fetchone()
                active=conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND id<>? AND returned_at IS NULL",(asset_id,ident)).fetchone()
                status='Defective' if defect else 'Under Maintenance' if maint else 'Assigned' if active else 'Available'
                conn.execute("UPDATE assets SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",(status,asset_id));self.audit(conn,user["id"],"Equipment returned",f"Assignment {ident} returned",asset_id);self.reply(200,{"ok":True});return
            if path == "/api/maintenance":
                asset_id=int(data.get("asset_id",0));asset=conn.execute("SELECT id FROM assets WHERE id=? AND archived_at IS NULL",(asset_id,)).fetchone()
                if not asset: raise ValueError("Asset not found")
                reported_at = self.date_value(data.get("reported_at"), "reported_at", True)
                technician = self.text(data,"technician",160,False) or "Unassigned"
                severity = self.text(data,"severity",30,False) or "Under Maintenance"
                if severity not in {"Under Maintenance", "Defective"}:
                    raise ValueError("Invalid severity")
                problem = self.text(data,"problem",1000)
                cur=conn.execute("INSERT INTO maintenance_records(asset_id,problem,reported_at,technician,status,actions,created_by) VALUES(?,?,?,?,?,?,?)",(asset_id,problem,reported_at,technician,"Reported",self.text(data,"actions",1000,False),user["id"]))
                conn.execute("UPDATE assets SET status=?,condition=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",(severity,severity,asset_id))
                self.audit(conn,user["id"],"Defective reported" if severity=="Defective" else "Maintenance reported",problem,asset_id)
                self.reply(201,{"id":cur.lastrowid});return
            if path.startswith("/api/maintenance/") and method == "PUT":
                ident=int(path.rsplit("/",1)[1]);status=self.text(data,"status",30)
                if status not in {"Reported","Under Inspection","Under Repair","Completed","Unrepairable"}: raise ValueError("Invalid maintenance status")
                row=conn.execute("SELECT asset_id FROM maintenance_records WHERE id=?",(ident,)).fetchone()
                if not row: raise ValueError("Maintenance record not found")
                conn.execute("UPDATE maintenance_records SET status=?,actions=?,completed_at=? WHERE id=?",(status,self.text(data,"actions",1000,False),time.strftime('%Y-%m-%d') if status in ('Completed','Unrepairable') else None,ident))
                asset_id=row[0];open_record=conn.execute("SELECT 1 FROM maintenance_records WHERE asset_id=? AND status IN ('Reported','Under Inspection','Under Repair')",(asset_id,)).fetchone();assignee=conn.execute("SELECT 1 FROM assignments WHERE asset_id=? AND returned_at IS NULL",(asset_id,)).fetchone()
                condition='Defective' if status=='Unrepairable' else 'Under Maintenance' if open_record else 'Good'
                asset_status='Defective' if condition=='Defective' else 'Under Maintenance' if open_record else 'Assigned' if assignee else 'Available'
                conn.execute("UPDATE assets SET condition=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?",(condition,asset_status,asset_id));self.audit(conn,user["id"],"Maintenance updated",f"Status: {status}",asset_id);self.reply(200,{"ok":True});return
            self.fail(404,"API endpoint not found")

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Content-Length", "0")
        self.end_headers()


if __name__ == "__main__":
    initialize()
    print(f"CLAMS listening at http://{HOST}:{PORT} (SQLite: {DB_PATH})")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
