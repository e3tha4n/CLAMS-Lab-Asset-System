import os
import tempfile
import json
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch
from http.server import ThreadingHTTPServer

import server


class PersistenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.db = Path(self.temp.name) / "test.sqlite3"
        self.path_patch = patch.object(server, "DB_PATH", self.db)
        self.path_patch.start()
        self.env_patch = patch.dict(os.environ, {"CLAMS_ADMIN_USER":"admin", "CLAMS_ADMIN_PASSWORD":"a-strong-test-password-987"}, clear=False)
        self.env_patch.start()
        server.initialize()
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.http.server_port}"
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
        self.csrf = ""
        self.login()

    def tearDown(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join(timeout=2)
        self.env_patch.stop()
        self.path_patch.stop()
        self.temp.cleanup()

    def test_schema_installs_default_categories_and_locations(self):
        with server.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM categories").fetchone()[0], 7)
            self.assertEqual(conn.execute("SELECT count(*) FROM locations").fetchone()[0], 4)

    def request(self, path, method="GET", data=None, authenticated=True):
        headers = {}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if authenticated and self.csrf and method not in ("GET",):
            headers["X-CSRF-Token"] = self.csrf
        req = urllib.request.Request(self.base + path, data=json.dumps(data).encode() if data is not None else None,
                                     headers=headers, method=method)
        try:
            with self.opener.open(req) as response:
                return response.status, json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read() or b"{}")
            finally:
                error.close()

    def login(self):
        status, body = self.request("/api/login", "POST", {"username":"admin", "password":"a-strong-test-password-987"}, authenticated=False)
        self.assertEqual(status, 200)
        self.csrf = body["csrf"]

    def test_database_rejects_duplicate_asset_tags(self):
        with server.connect() as conn:
            cat = conn.execute("SELECT id FROM categories LIMIT 1").fetchone()[0]
            loc = conn.execute("SELECT id FROM locations LIMIT 1").fetchone()[0]
            args = ("DUP-1", "Device", cat, loc)
            conn.execute("INSERT INTO assets(tag,name,category_id,location_id) VALUES(?,?,?,?)", args)
            with self.assertRaises(Exception):
                conn.execute("INSERT INTO assets(tag,name,category_id,location_id) VALUES(?,?,?,?)", args)

    def test_database_rejects_two_active_assignments(self):
        with server.connect() as conn:
            cat = conn.execute("SELECT id FROM categories LIMIT 1").fetchone()[0]
            loc = conn.execute("SELECT id FROM locations LIMIT 1").fetchone()[0]
            asset = conn.execute("INSERT INTO assets(tag,name,category_id,location_id) VALUES('AS-1','Device',?,?)", (cat,loc)).lastrowid
            conn.execute("INSERT INTO assignments(asset_id,recipient,role,assigned_at) VALUES(?,?,?,?)", (asset,'A','Student','2026-01-01'))
            with self.assertRaises(Exception):
                conn.execute("INSERT INTO assignments(asset_id,recipient,role,assigned_at) VALUES(?,?,?,?)", (asset,'B','Student','2026-01-02'))

    def test_password_hashing_and_verification(self):
        import hashlib, secrets
        salt = secrets.token_bytes(16)
        stored = f"scrypt${salt.hex()}${hashlib.scrypt(b'correct horse battery staple', salt=salt, n=2**14, r=8, p=1).hex()}"
        self.assertTrue(server.password_matches("correct horse battery staple", stored))
        self.assertFalse(server.password_matches("wrong password", stored))

    def test_authenticated_assignment_maintenance_and_return(self):
        status, locations = self.request("/api/locations")
        self.assertEqual(status, 200)
        status, assets = self.request("/api/assets", "POST", {"tag":"HTTP-PC-1", "name":"Test workstation", "category":"Desktop Computers", "location":"Computer Laboratory 1"})
        self.assertEqual(status, 201)
        asset_id = assets["id"]
        status, assignment = self.request("/api/assignments", "POST", {"asset_id":asset_id,"recipient":"Test Person","role":"Instructor","assigned_at":"2026-01-10"})
        self.assertEqual(status, 201)
        duplicate, _ = self.request("/api/assignments", "POST", {"asset_id":asset_id,"recipient":"Second Person","role":"Student","assigned_at":"2026-01-11"})
        self.assertEqual(duplicate, 400)
        status, _ = self.request(f"/api/assignments/{assignment['id']}/return", "POST", {"returned_at":"2026-01-11"})
        self.assertEqual(status, 200)
        status, record = self.request("/api/maintenance", "POST", {"asset_id":asset_id,"problem":"Fan noise","reported_at":"2026-01-12","technician":"Technician"})
        self.assertEqual(status, 201)
        status, rows = self.request("/api/assets")
        current = next(row for row in rows if row["id"] == asset_id)
        self.assertEqual(current["status"], "Under Maintenance")
        self.assertEqual(status, 200)
        self.assertTrue(record["id"])

    def test_unauthenticated_api_is_rejected(self):
        self.opener = urllib.request.build_opener()
        status, _ = self.request("/api/assets", authenticated=False)
        self.assertEqual(status, 401)

    def test_asset_crud_dashboard_counts_and_archive_retains_history(self):
        payload = {"tag":"CRUD-PC-1","name":"CRUD workstation","category":"Desktop Computers",
                   "location":"Computer Laboratory 1","cost":2500}
        status, created = self.request("/api/assets", "POST", payload)
        self.assertEqual(status, 201)
        ident = created["id"]
        original_opener, original_csrf = self.opener, self.csrf
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
        self.login()
        status, second_browser = self.request("/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertIn(ident, [row["id"] for row in second_browser["assets"]])
        self.opener, self.csrf = original_opener, original_csrf
        status, state = self.request("/api/bootstrap")
        self.assertEqual(status, 200)
        self.assertIn(ident, [row["id"] for row in state["assets"]])
        status, summary = self.request("/api/reports/summary")
        self.assertEqual(status, 200)
        self.assertEqual(summary["total"], 1)
        invalid, _ = self.request("/api/assets", "POST", {**payload,"tag":"BAD-PC","cost":-1})
        self.assertEqual(invalid, 400)
        payload.update({"name":"Updated workstation","cost":3000})
        status, _ = self.request(f"/api/assets/{ident}", "PUT", payload)
        self.assertEqual(status, 200)
        status, assets = self.request("/api/assets")
        self.assertEqual(next(row for row in assets if row["id"] == ident)["name"], "Updated workstation")
        status, _ = self.request("/api/assignments", "POST", {"asset_id":ident,"recipient":"History Owner",
            "role":"Instructor","assigned_at":"2026-02-01"})
        self.assertEqual(status, 201)
        status, _ = self.request(f"/api/assets/{ident}", "DELETE")
        self.assertEqual(status, 200)
        status, assets = self.request("/api/assets")
        self.assertNotIn(ident, [row["id"] for row in assets])
        with server.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM assignments WHERE asset_id=?",(ident,)).fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT archived_at FROM assets WHERE id=?",(ident,)).fetchone()[0] is not None, True)

    def test_record_history_import_is_idempotent_and_keeps_original_payload(self):
        record = {"id":"legacy-asset-1","type":"asset","data":{"assetTag":"OLD-PC-1"},
                  "reason":"Existing browser record","createdAt":"2026-01-02T03:04:05Z"}
        status, result = self.request("/api/record-history", "POST", {"records":[record]})
        self.assertEqual(status, 200)
        self.assertEqual(result["inserted"], 1)
        status, result = self.request("/api/record-history", "POST", {"records":[record]})
        self.assertEqual(status, 200)
        self.assertEqual(result["inserted"], 0)
        status, rows = self.request("/api/record-history")
        self.assertEqual(status, 200)
        self.assertEqual(len([row for row in rows if row["id"] == "legacy-asset-1"]), 1)

    def test_category_and_location_management_persist_and_archive(self):
        status, category = self.request("/api/categories", "POST", {"name":"Imported devices"})
        self.assertEqual(status, 201)
        status, _ = self.request(f"/api/categories/{category['id']}", "PUT", {"name":"Lab devices","active":True})
        self.assertEqual(status, 200)
        status, categories = self.request("/api/categories")
        self.assertIn("Lab devices", [row["name"] for row in categories])
        status, _ = self.request(f"/api/categories/{category['id']}", "DELETE")
        self.assertEqual(status, 200)
        status, categories = self.request("/api/categories")
        self.assertFalse(next(row for row in categories if row["id"] == category["id"])["active"])
        status, location = self.request("/api/locations", "POST", {"name":"Temporary lab","description":"Test"})
        self.assertEqual(status, 201)
        status, _ = self.request(f"/api/locations/{location['id']}", "PUT", {"name":"Temporary lab 2","description":"Updated"})
        self.assertEqual(status, 200)
        status, _ = self.request(f"/api/locations/{location['id']}", "DELETE")
        self.assertEqual(status, 200)

    def test_asset_records_form_commits_entity_and_history_together(self):
        asset_record = {"id":"form-asset-1","type":"asset","apply":True,
            "data":{"operation":"Add","assetTag":"FORM-PC-1","equipmentName":"Form workstation",
                "category":"Desktop Computers","location":"Computer Laboratory 1","condition":"Good",
                "status":"Available","purchaseCost":"100"},"reason":"New equipment received",
            "createdAt":"2026-04-01T00:00:00Z"}
        status, result = self.request("/api/record-history", "POST", asset_record)
        self.assertEqual(status, 200, result)
        status, result = self.request("/api/record-history", "POST", asset_record)
        self.assertEqual(status, 200, result)
        self.assertEqual(result["inserted"], 0)
        with server.connect() as conn:
            asset_id = conn.execute("SELECT id FROM assets WHERE tag='FORM-PC-1'").fetchone()[0]
            self.assertEqual(conn.execute("SELECT count(*) FROM record_history WHERE legacy_id='form-asset-1'").fetchone()[0], 1)
        assignment = {"id":"form-assignment-1","type":"assignment","apply":True,
            "data":{"assetTag":"FORM-PC-1","recipient":"Form recipient","recipientType":"Instructor","assignmentDate":"2026-04-02"},
            "reason":"Temporary equipment assignment","createdAt":"2026-04-02T00:00:00Z"}
        status, _ = self.request("/api/record-history", "POST", assignment)
        self.assertEqual(status, 200)
        maintenance = {"id":"form-maintenance-1","type":"maintenance","apply":True,
            "data":{"assetTag":"FORM-PC-1","problem":"Fan noise","dateReported":"2026-04-03",
                "technician":"Tech","maintenanceStatus":"Pending"},"reason":"Repair requested","createdAt":"2026-04-03T00:00:00Z"}
        status, _ = self.request("/api/record-history", "POST", maintenance)
        self.assertEqual(status, 200)
        with server.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM assignments WHERE asset_id=?",(asset_id,)).fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT count(*) FROM maintenance_records WHERE asset_id=?",(asset_id,)).fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT status FROM assets WHERE id=?",(asset_id,)).fetchone()[0], "Under Maintenance")
        invalid = {**asset_record,"id":"form-invalid-1","data":{**asset_record["data"],"assetTag":"FORM-PC-BAD","operation":"Add","purchaseCost":"-5"}}
        status, _ = self.request("/api/record-history", "POST", invalid)
        self.assertEqual(status, 400)
        with server.connect() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM record_history WHERE legacy_id='form-invalid-1'").fetchone()[0], 0)

    def test_localstorage_asset_import_preserves_existing_database_rows(self):
        status, created = self.request("/api/assets", "POST", {"tag":"KEEP-PC-1","name":"Database version",
            "category":"Desktop Computers","location":"Computer Laboratory 1"})
        self.assertEqual(status, 201)
        legacy_records = [
            {"id":"legacy-add-asset","type":"asset","data":{"operation":"Add","assetTag":"RECORD-PC-3",
             "equipmentName":"Asset Records workstation","category":"Desktop Computers","location":"Computer Laboratory 1",
             "condition":"Good","status":"Available","purchaseCost":"10"},"reason":"Imported asset entry","createdAt":"2026-01-01T00:00:00Z"},
            {"id":"legacy-assign-asset","type":"assignment","data":{"assetTag":"RECORD-PC-3","recipient":"Legacy instructor",
             "recipientType":"Instructor","assignmentDate":"2026-01-02"},"reason":"Imported assignment entry","createdAt":"2026-01-02T00:00:00Z"}
        ]
        snapshot = {"records":legacy_records,"dashboard":{"categories":[],"locations":[],"assets":[
            {"tag":"KEEP-PC-1","name":"Browser version","category":"Desktop Computers",
             "location":"Computer Laboratory 1","condition":"Good","status":"Available","cost":1},
            {"tag":"LEGACY-PC-2","name":"Imported asset","category":"Desktop Computers",
             "location":"Computer Laboratory 1","condition":"Good","status":"Available","cost":2}],
             "assignments":[{"tag":"LEGACY-PC-2","recipient":"Legacy user","role":"Instructor","date":"2026-03-01","returnDate":"2026-03-10","notes":"Imported assignment"}],
             "maintenance":[{"tag":"LEGACY-PC-2","problem":"Legacy issue","date":"2026-03-02","technician":"Legacy tech","status":"Pending","notes":"Imported maintenance"}]}}
        status, result = self.request("/api/record-history", "POST", snapshot)
        self.assertEqual(status, 200, result)
        status, _ = self.request("/api/record-history", "POST", snapshot)
        self.assertEqual(status, 200)
        status, assets = self.request("/api/assets")
        self.assertEqual(next(a for a in assets if a["id"] == created["id"])["name"], "Database version")
        self.assertIn("LEGACY-PC-2", [a["tag"] for a in assets])
        self.assertIn("RECORD-PC-3", [a["tag"] for a in assets])
        with server.connect() as conn:
            asset_id = conn.execute("SELECT id FROM assets WHERE tag='LEGACY-PC-2'").fetchone()[0]
            self.assertEqual(conn.execute("SELECT count(*) FROM assignments WHERE asset_id=?",(asset_id,)).fetchone()[0], 1)
            self.assertEqual(conn.execute("SELECT count(*) FROM maintenance_records WHERE asset_id=?",(asset_id,)).fetchone()[0], 1)
            record_asset_id = conn.execute("SELECT id FROM assets WHERE tag='RECORD-PC-3'").fetchone()[0]
            self.assertEqual(conn.execute("SELECT count(*) FROM assignments WHERE asset_id=?",(record_asset_id,)).fetchone()[0], 1)

    def test_static_assets_and_options_no_content(self):
        with self.opener.open(self.base + "/static/css/app.css") as response:
            self.assertEqual(response.status, 200)
            self.assertIn("text/css", response.headers.get("Content-Type", ""))
        with self.opener.open(self.base + "/static/js/app.js") as response:
            self.assertEqual(response.status, 200)
            self.assertIn("application/javascript", response.headers.get("Content-Type", ""))
        req = urllib.request.Request(self.base + "/static/../server.py", method="GET")
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.opener.open(req)
        self.assertEqual(ctx.exception.code, 404)
        opt_req = urllib.request.Request(self.base + "/api/assets", method="OPTIONS")
        with self.opener.open(opt_req) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.read(), b"")

    def test_user_management_crud_and_location_not_found(self):
        status, body = self.request("/api/locations/9999", "PUT", {"name": "Ghost Lab", "description": ""})
        self.assertEqual(status, 400)
        status, created = self.request("/api/users", "POST", {
            "username": "tech1",
            "display_name": "Lab Tech One",
            "role": "Laboratory Technician",
            "password": "tech-strong-password-123"
        })
        self.assertEqual(status, 201)
        user_id = created["id"]
        status, _ = self.request(f"/api/users/{user_id}", "PUT", {
            "display_name": "Lab Tech Updated",
            "role": "Instructor",
            "active": True
        })
        self.assertEqual(status, 200)
        status, boot = self.request("/api/bootstrap")
        self.assertEqual(status, 200)
        matched = [u for u in boot["users"] if u["id"] == user_id]
        self.assertEqual(len(matched), 1)
        self.assertEqual(matched[0]["display_name"], "Lab Tech Updated")
        self.assertEqual(matched[0]["role"], "Instructor")

    def test_change_password_and_pagination(self):
        self.request("/api/assets", "POST", {
            "tag": "PAG-001", "name": "Paged PC 1", "category": "Desktop Computers",
            "location": "Computer Laboratory 1", "condition": "Good", "status": "Available"
        })
        self.request("/api/assets", "POST", {
            "tag": "PAG-002", "name": "Paged PC 2", "category": "Desktop Computers",
            "location": "Computer Laboratory 1", "condition": "Good", "status": "Available"
        })
        status, paged = self.request("/api/assets?page=1&limit=1")
        self.assertEqual(status, 200)
        self.assertEqual(paged["total"], 2)
        self.assertEqual(paged["pages"], 2)
        self.assertEqual(len(paged["items"]), 1)

        status, _ = self.request("/api/change-password", "POST", {
            "current_password": "a-strong-test-password-987",
            "new_password": "new-strong-test-password-123"
        })
        self.assertEqual(status, 200)
        status, _ = self.request("/api/login", "POST", {
            "username": "admin",
            "password": "new-strong-test-password-123"
        }, authenticated=False)
        self.assertEqual(status, 200)

    def test_distinct_role_permissions_and_user_defective_report(self):
        # Create asset as Administrator
        status, created_asset = self.request("/api/assets", "POST", {
            "tag": "ROLE-01", "name": "Lab PC 1", "category": "Desktop Computers",
            "location": "Computer Laboratory 1", "condition": "Good", "status": "Available"
        })
        self.assertEqual(status, 201)
        asset_id = created_asset["id"]

        # Create Technician, Instructor, and User accounts
        for uname, role in [("tech_u", "Laboratory Technician"), ("inst_u", "Instructor"), ("std_u", "User")]:
            st, _ = self.request("/api/users", "POST", {
                "username": uname, "display_name": uname, "role": role, "password": "role-test-password-123"
            })
            self.assertEqual(st, 201)

        def login_as(username):
            opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
            req = urllib.request.Request(
                self.base + "/api/login",
                data=json.dumps({"username": username, "password": "role-test-password-123"}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with opener.open(req) as resp:
                csrf = json.loads(resp.read())["csrf"]
            def call(path, method="GET", data=None):
                headers = {"X-CSRF-Token": csrf} if method != "GET" else {}
                if data is not None:
                    headers["Content-Type"] = "application/json"
                r = urllib.request.Request(
                    self.base + path,
                    data=json.dumps(data).encode() if data is not None else None,
                    headers=headers,
                    method=method,
                )
                try:
                    with opener.open(r) as resp:
                        return resp.status, json.loads(resp.read() or b"{}")
                except urllib.error.HTTPError as err:
                    try:
                        return err.code, json.loads(err.read() or b"{}")
                    finally:
                        err.close()
            return call

        user_call = login_as("std_u")
        inst_call = login_as("inst_u")
        tech_call = login_as("tech_u")

        # User cannot create assets, assignments, or update maintenance status
        self.assertEqual(user_call("/api/assets", "POST", {"tag": "X-1", "name": "X", "category": "Desktop Computers", "location": "Computer Laboratory 1"})[0], 403)
        self.assertEqual(user_call("/api/assignments", "POST", {"asset_id": asset_id, "recipient": "Me", "role": "Student", "assigned_at": "2026-12-09"})[0], 403)

        # User CAN report a defective item
        st, report = user_call("/api/maintenance", "POST", {
            "asset_id": asset_id, "problem": "Broken power button", "severity": "Defective", "reported_at": "2026-12-09"
        })
        self.assertEqual(st, 201)
        maint_id = report["id"]
        self.assertEqual(user_call(f"/api/maintenance/{maint_id}", "PUT", {"status": "Completed", "actions": "Done"})[0], 403)

        # Instructor and Technician both see the User's defective report with reporter_name
        _, inst_boot = inst_call("/api/bootstrap")
        self.assertEqual(inst_boot["maintenance"][0]["reporter_name"], "std_u")
        self.assertEqual(inst_boot["maintenance"][0]["reporter_role"], "User")
        self.assertTrue(any(u["username"] == "tech_u" for u in inst_boot["users"]))

        # User cannot forward; Instructor CAN forward User's report to Technician
        self.assertEqual(user_call(f"/api/maintenance/{maint_id}/forward", "POST", {"technician": "tech_u"})[0], 403)
        self.assertEqual(inst_call(f"/api/maintenance/{maint_id}/forward", "POST", {"technician": "tech_u", "notes": "Check PSU"})[0], 200)
        _, tech_boot = tech_call("/api/bootstrap")
        self.assertEqual(tech_boot["maintenance"][0]["status"], "Under Inspection")
        self.assertEqual(tech_boot["maintenance"][0]["technician"], "tech_u")

        # Instructor cannot create assets or update maintenance, CAN be blocked on categories
        self.assertEqual(inst_call("/api/assets", "POST", {"tag": "X-2", "name": "X", "category": "Desktop Computers", "location": "Computer Laboratory 1"})[0], 403)
        self.assertEqual(inst_call(f"/api/maintenance/{maint_id}", "PUT", {"status": "Completed", "actions": "Done"})[0], 403)

        # Technician CAN update maintenance, CANNOT create categories or users
        self.assertEqual(tech_call("/api/categories", "POST", {"name": "Blocked Cat"})[0], 403)
        self.assertEqual(tech_call("/api/users", "POST", {"username": "x", "display_name": "x", "role": "User", "password": "role-test-password-123"})[0], 403)
        self.assertEqual(tech_call(f"/api/maintenance/{maint_id}", "PUT", {"status": "Completed", "actions": "Replaced switch"})[0], 200)

        # Instructor CAN assign the now-available asset
        self.assertEqual(inst_call("/api/assignments", "POST", {"asset_id": asset_id, "recipient": "Class 4A", "role": "Instructor", "assigned_at": "2026-12-09"})[0], 201)

    def test_username_editable_by_admin_and_user(self):
        status, created = self.request("/api/users", "POST", {
            "username": "user_one", "display_name": "User One", "role": "User", "password": "User12026!"
        })
        self.assertEqual(status, 201)
        uid = created["id"]

        # Admin edits username
        status, _ = self.request(f"/api/users/{uid}", "PUT", {
            "username": "user_one_admin", "display_name": "User One", "role": "User", "active": True
        })
        self.assertEqual(status, 200)

        # User logs in with updated username and edits their own username
        u_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor())
        def u_call(path, method="GET", body=None, csrf=""):
            h = {"Content-Type": "application/json"} if body is not None else {}
            if csrf and method != "GET":
                h["X-CSRF-Token"] = csrf
            req = urllib.request.Request(self.base + path, data=(json.dumps(body).encode() if body is not None else None), headers=h, method=method)
            try:
                with u_opener.open(req) as resp:
                    return resp.status, json.loads(resp.read() or b"{}")
            except urllib.error.HTTPError as err:
                try:
                    return err.code, json.loads(err.read() or b"{}")
                finally:
                    err.close()

        st, sess = u_call("/api/login", "POST", {"username": "user_one_admin", "password": "User12026!"})
        self.assertEqual(st, 200)
        st, prof = u_call("/api/profile", "POST", {"username": "user_one_self", "display_name": "User Self"}, csrf=sess["csrf"])
        self.assertEqual(st, 200)
        self.assertEqual(prof["username"], "user_one_self")

        # Duplicate username rejected with 409
        st, _ = u_call("/api/profile", "POST", {"username": "admin", "display_name": "User Self"}, csrf=sess["csrf"])
        self.assertEqual(st, 409)


if __name__ == "__main__":
    unittest.main()
