"""Web OJS API tests. Run with the web OJS environment:

    workspace/web-ojs-venv/Scripts/python.exe -m unittest web-ojs/tests/test_server.py
"""
import importlib
import os
import sys
import tempfile
import unittest
from pathlib import Path

SERVER = Path(__file__).resolve().parents[1] / "server"

CONFIG = {
    "INFO": {
        "season_year": "2026", "tournament_short_name": "Testville", "tournament_long_name": "Testville 2026 Qualifier",
        "using_divisions": True, "robot_game_max_score": 530, "advancing_count_d1": 1, "advancing_count_d2": 1,
        "ojs_files": [{"division": "D1", "filename": "t-D1.xlsm"}, {"division": "D2", "filename": "t-D2.xlsm"}],
    },
    "AWARDS": [
        {"ID": "J_AWD_CHAMP", "Name": "Champions", "DivAwd": True, "Labels": ["Champions 1st Place", "Champions 2nd Place"], "D1_count": 1, "D2_count": 2, "ScriptTagD1": "A", "ScriptTagD2": "B"},
        {"ID": "J_AWD_Judges", "Name": "Judges", "DivAwd": False, "Labels": ["Judges 1", "Judges 2"], "TournCount": 1, "ScriptTagNoDiv": "J"},
        {"ID": "P_AWD_RG", "Name": "Robot Game", "DivAwd": True, "Labels": ["Robot Game 1st Place"], "D1_count": 1, "D2_count": 1, "ScriptTagD1": "R1", "ScriptTagD2": "R2"},
    ],
}
TEAMS = [{"number": 101, "name": "Alpha", "division": "D1"}, {"number": 202, "name": "Bravo", "division": "D2"}]
H = {"x-ojs": "1"}


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["OJS_DB"] = str(Path(self.tmp.name) / "ojs.sqlite3")
        os.environ["OJS_INSECURE_COOKIE"] = "1"  # TestClient talks plain http
        sys.path.insert(0, str(SERVER))
        for name in ("app", "manage"):
            sys.modules.pop(name, None)
        self.app = importlib.import_module("app")
        from fastapi.testclient import TestClient
        self.TestClient = TestClient
        self.app.db.execute("insert into settings values('admin_password', ?)", (self.app.hash_secret("correct horse battery"),))
        self.admin = self.client()
        self.assertEqual(self.admin.post("/api/admin/login", json={"password": "correct horse battery"}).status_code, 200)
        r = self.admin.post("/api/admin/tournaments", headers=H, json={
            "config": CONFIG, "teams": TEAMS, "ja_pin": "111111", "judge_pin": "222222",
            "cells": [{"team": 101, "field": "RG1", "value": 200}]})
        self.assertEqual(r.status_code, 200, r.text)
        self.slug = r.json()["slug"]

    def tearDown(self):
        self.app.db.close()
        sys.path.remove(str(SERVER))
        self.tmp.cleanup()

    def client(self):
        return self.TestClient(self.app.app)

    def login(self, pin):
        c = self.client()
        r = c.post("/api/login", json={"slug": self.slug, "pin": pin})
        return c, r

    def put(self, c, *changes):
        return c.put(f"/api/t/{self.slug}/cells", headers=H, json={"changes": list(changes)})

    def test_import_and_state(self):
        self.assertEqual(self.slug, "2026-testville")
        ja, r = self.login("111111")
        self.assertEqual(r.json()["role"], "ja")
        state = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(len(state["teams"]), 2)
        self.assertEqual(state["cells"], {"101|RG1": 200})

    def test_pins_and_roles(self):
        self.assertEqual(self.login("999999")[1].status_code, 401)
        judge, r = self.login("222222")
        self.assertEqual(r.json()["role"], "judge")
        self.assertEqual(self.put(judge, {"team": 101, "field": "IP0", "value": 3}).status_code, 200)
        self.assertEqual(self.put(judge, {"team": 101, "field": "RG1", "value": 100}).status_code, 403)
        self.assertEqual(judge.get(f"/api/t/{self.slug}/audit").status_code, 403)
        self.assertEqual(judge.get("/api/admin/tournaments").status_code, 403)

    def test_requires_session_and_header(self):
        self.assertEqual(self.client().get(f"/api/t/{self.slug}/state").status_code, 401)
        ja, _ = self.login("111111")
        r = ja.put(f"/api/t/{self.slug}/cells", json={"changes": [{"team": 101, "field": "IP0", "value": 3}]})
        self.assertEqual(r.status_code, 403)

    def test_value_rules(self):
        ja, _ = self.login("111111")
        bad = [("IP0", 5), ("IP0", "3"), ("RD9", -1), ("GP1", 1), ("RG2", 531), ("RG2", 1.5), ("ADV", "Maybe"),
               ("AWARD", "Champions 2nd Place"),  # D1 has only one Champions award
               ("AWARD", "Judges 2"),  # tournament allocates one Judges award
               ("AWARD", "Robot Game 1st Place"), ("XX", 1)]
        for field, value in bad:
            self.assertIn(self.put(ja, {"team": 101, "field": field, "value": value}).status_code, (400, 422), (field, value))
        good = [("IP0", 4), ("GP1", 0), ("RG2", 530), ("ADV", "Alt"), ("AWARD", "Judges 1"), ("NOTE", "check RG3")]
        for field, value in good:
            self.assertEqual(self.put(ja, {"team": 101, "field": field, "value": value}).status_code, 200, (field, value))
        self.assertEqual(self.put(ja, {"team": 202, "field": "AWARD", "value": "Champions 2nd Place"}).status_code, 200)

    def test_bad_batch_is_atomic(self):
        ja, _ = self.login("111111")
        r = self.put(ja, {"team": 101, "field": "IP0", "value": 3}, {"team": 101, "field": "IP1", "value": 9})
        self.assertEqual(r.status_code, 400)
        self.assertNotIn("101|IP0", ja.get(f"/api/t/{self.slug}/state").json()["cells"])

    def test_changes_conflicts_and_audit(self):
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        r = self.put(judge, {"team": 101, "field": "IP0", "value": 3}).json()
        seen = r["rev"]
        changes = ja.get(f"/api/t/{self.slug}/changes", params={"since": seen - 1}).json()
        self.assertEqual(changes["cells"], [{"team": 101, "field": "IP0", "value": 3, "rev": seen}])
        self.put(ja, {"team": 101, "field": "IP0", "value": 4})
        # The judge edits from a stale view: rejected as a conflict, not silently overwritten.
        r = self.put(judge, {"team": 101, "field": "IP0", "value": 2, "base_rev": seen}).json()
        self.assertEqual(r["applied"], [])
        self.assertEqual(r["conflicts"][0]["value"], 4)
        # Clearing a cell is a change too.
        self.put(ja, {"team": 101, "field": "IP0", "value": None})
        self.assertNotIn("101|IP0", ja.get(f"/api/t/{self.slug}/state").json()["cells"])
        audit = ja.get(f"/api/t/{self.slug}/audit").json()
        self.assertEqual([a["actor"] for a in audit[:3]], ["Judge Advisor", "Judge Advisor", "Judge"])

    def test_login_throttle(self):
        for _ in range(10):
            self.login("000000")
        self.assertEqual(self.login("111111")[1].status_code, 429)

    def test_pin_change_signs_out(self):
        ja, _ = self.login("111111")
        self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/pins", headers=H, json={"ja_pin": "333333"}).status_code, 200)
        self.assertEqual(ja.get(f"/api/t/{self.slug}/state").status_code, 401)
        self.assertEqual(self.login("333333")[1].json()["role"], "ja")

    def test_rename_and_meta_rev(self):
        ja, _ = self.login("111111")
        before = ja.get(f"/api/t/{self.slug}/changes", params={"since": 0}).json()["meta_rev"]
        self.assertEqual(ja.put(f"/api/t/{self.slug}/teams/101", headers=H, json={"name": "Alpha Prime"}).status_code, 200)
        after = ja.get(f"/api/t/{self.slug}/changes", params={"since": 0}).json()["meta_rev"]
        self.assertEqual(after, before + 1)
        names = {t["number"]: t["name"] for t in ja.get(f"/api/t/{self.slug}/state").json()["teams"]}
        self.assertEqual(names[101], "Alpha Prime")

    def test_practice_random_fills_blanks_only(self):
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        self.assertEqual(judge.post(f"/api/t/{self.slug}/practice/random", headers=H, json={}).status_code, 403)
        r = ja.post(f"/api/t/{self.slug}/practice/random", headers=H, json={})
        self.assertEqual(r.status_code, 200, r.text)
        # 2 teams x 26 scores, minus the RG1 the import already set.
        self.assertEqual(r.json()["written"], 2 * 26 - 1)
        state = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertTrue(state["tournament"]["practice"])
        self.assertEqual(state["cells"]["101|RG1"], 200)
        for key, value in state["cells"].items():
            field = key.split("|")[1]
            if field.startswith(("IP", "RD")):
                self.assertIn(value, (1, 2, 3, 4))
            elif field.startswith("GP"):
                self.assertIn(value, (2, 3, 4))
            else:
                self.assertTrue(0 <= value <= 530)
        r = ja.post(f"/api/t/{self.slug}/practice/random", headers=H, json={"overwrite": True})
        self.assertEqual(r.json()["written"], 2 * 26)

    def test_practice_clear(self):
        ja, _ = self.login("111111")
        ja.post(f"/api/t/{self.slug}/practice/random", headers=H, json={})
        self.put(ja, {"team": 101, "field": "AWARD", "value": "Judges 1"})
        before = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(ja.post(f"/api/t/{self.slug}/practice/clear", headers=H, json={"confirm": "yes"}).status_code, 400)
        r = ja.post(f"/api/t/{self.slug}/practice/clear", headers=H, json={"confirm": "CLEAR"})
        self.assertEqual(r.status_code, 200, r.text)
        after = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(after["cells"], {})
        self.assertFalse(after["tournament"]["practice"])
        self.assertEqual(after["tournament"]["generation"], before["tournament"]["generation"] + 1)
        self.assertEqual(len(after["teams"]), 2)
        self.assertEqual([a["field"] for a in ja.get(f"/api/t/{self.slug}/audit").json()], ["CLEARED"])
        # An edit queued offline before the clear is refused, not resurrected.
        stale = ja.put(f"/api/t/{self.slug}/cells", headers=H, json={"generation": before["tournament"]["generation"], "changes": [{"team": 101, "field": "IP0", "value": 3}]})
        self.assertEqual(stale.status_code, 409)
        fresh = ja.put(f"/api/t/{self.slug}/cells", headers=H, json={"generation": after["tournament"]["generation"], "changes": [{"team": 101, "field": "IP0", "value": 3}]})
        self.assertEqual(fresh.status_code, 200)

    def test_migrates_older_database(self):
        self.app.db.close()
        path = os.environ["OJS_DB"]
        old = __import__("sqlite3").connect(path)
        old.executescript("drop table cells; drop table teams; drop table tournaments; create table tournaments(slug text primary key, name text not null, config text not null, dual_emcee integer not null default 0, ja_pin text not null, judge_pin text not null, archived integer not null default 0, rev integer not null default 0, created_at real not null);")
        old.close()
        conn = self.app.connect()
        columns = {r["name"] for r in conn.execute("pragma table_info(tournaments)")}
        self.assertTrue({"generation", "practice"} <= columns)
        self.assertTrue({"room", "slot"} <= {r["name"] for r in conn.execute("pragma table_info(teams)")})
        self.app.db = conn

    def schedule(self, c, entries, replace=False):
        return c.put(f"/api/t/{self.slug}/schedule", headers=H, json={"entries": entries, "replace": replace})

    def test_schedule_and_rooms(self):
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        self.assertEqual(self.schedule(judge, [{"team": 101, "room": "Room A", "slot": "9:00"}]).status_code, 403)
        self.assertEqual(self.schedule(ja, [{"team": 999, "room": "Room A"}]).status_code, 400)
        self.assertEqual(self.schedule(ja, [{"team": 101, "room": "Room A", "slot": "9:00"}, {"team": 101, "room": "Room B"}]).status_code, 400)
        before = ja.get(f"/api/t/{self.slug}/changes?since=0").json()["meta_rev"]
        self.assertEqual(self.schedule(ja, [{"team": 101, "room": " Room A ", "slot": "9:00"}, {"team": 202, "room": "Room B", "slot": "9:30"}]).status_code, 200)
        self.assertGreater(ja.get(f"/api/t/{self.slug}/changes?since=0").json()["meta_rev"], before)
        rooms = judge.get(f"/api/t/{self.slug}/rooms").json()
        self.assertEqual(rooms, [{"room": "Room A", "teams": [{"number": 101, "name": "Alpha", "slot": "9:00"}]},
                                 {"room": "Room B", "teams": [{"number": 202, "name": "Bravo", "slot": "9:30"}]}])
        # replace=True takes unlisted teams out of their rooms.
        self.assertEqual(self.schedule(ja, [{"team": 101, "room": "Room A", "slot": "9:00"}], replace=True).status_code, 200)
        self.assertEqual([r["room"] for r in judge.get(f"/api/t/{self.slug}/rooms").json()], ["Room A"])

    def test_judge_room_limits_view_and_writes(self):
        ja, _ = self.login("111111")
        self.schedule(ja, [{"team": 101, "room": "Room A", "slot": "9:00"}, {"team": 202, "room": "Room B", "slot": "9:30"}])
        self.put(ja, {"team": 202, "field": "IP0", "value": 2})
        judge, _ = self.login("222222")
        self.assertEqual(judge.put(f"/api/t/{self.slug}/myroom", headers=H, json={"room": "Nowhere"}).status_code, 404)
        self.assertEqual(ja.put(f"/api/t/{self.slug}/myroom", headers=H, json={"room": "Room A"}).status_code, 403)
        r = judge.put(f"/api/t/{self.slug}/myroom", headers=H, json={"room": "Room A"})
        self.assertEqual(r.json(), {"role": "judge", "slug": self.slug, "label": "Judge (Room A)", "room": "Room A"})
        self.assertEqual(judge.get("/api/me").json()["room"], "Room A")
        state = judge.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual([t["number"] for t in state["teams"]], [101])
        self.assertEqual(state["cells"], {"101|RG1": 200})  # Room B's entries are not sent
        self.assertEqual(judge.get(f"/api/t/{self.slug}/changes?since=0").json()["cells"], [{"team": 101, "field": "RG1", "value": 200, "rev": 1}])
        self.assertEqual(self.put(judge, {"team": 202, "field": "IP1", "value": 3}).status_code, 403)
        self.assertEqual(self.put(judge, {"team": 101, "field": "IP1", "value": 3}).status_code, 200)
        audit = ja.get(f"/api/t/{self.slug}/audit").json()
        self.assertEqual(audit[0]["actor"], "Judge (Room A)")
        # The Judge Advisor still sees everything.
        self.assertEqual(len(ja.get(f"/api/t/{self.slug}/state").json()["teams"]), 2)

    def test_feedback_fields(self):
        judge, _ = self.login("222222")
        good = [("IPX3", "Interviewed three experts"), ("RDX9", "Great energy"), ("CVG", "Teamwork"), ("RDT", "Try sensors"), ("CANDB", "Yes"), ("CANDM", None)]
        for field, value in good:
            self.assertEqual(self.put(judge, {"team": 101, "field": field, "value": value}).status_code, 200, field)
        for field, value in [("CANDR", "No"), ("CANDR", 1), ("IPX0", "x" * 1001), ("IPXA", "hi")]:
            self.assertIn(self.put(judge, {"team": 101, "field": field, "value": value}).status_code, (400, 403, 422), field)

    def test_duplicate_import_and_delete(self):
        body = {"config": CONFIG, "teams": TEAMS, "ja_pin": "111111", "judge_pin": "222222"}
        self.assertEqual(self.admin.post("/api/admin/tournaments", headers=H, json=body).status_code, 409)
        self.assertEqual(self.admin.delete(f"/api/admin/tournaments/{self.slug}", headers=H).status_code, 200)
        self.assertEqual(self.admin.post("/api/admin/tournaments", headers=H, json=body).status_code, 200)


if __name__ == "__main__":
    unittest.main()
