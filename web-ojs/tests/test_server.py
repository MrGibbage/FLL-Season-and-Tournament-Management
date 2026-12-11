"""Web OJS API tests. Run with the web OJS environment:

    workspace/web-ojs-venv/Scripts/python.exe -m unittest web-ojs/tests/test_server.py
"""
import importlib
import json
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
        self.assertTrue({"generation", "practice", "emcee_pin"} <= columns)
        self.assertTrue({"room", "slot", "entry_version"} <= {r["name"] for r in conn.execute("pragma table_info(teams)")})
        self.app.db = conn

    def enable_emcee(self):
        self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/pins", headers=H, json={"emcee_pin": "333333"}).status_code, 200)
        return self.login("333333")[0]

    def remove_team(self, client, number=202, version=1, confirm=None):
        return client.request('DELETE', f'/api/t/{self.slug}/teams/{number}', headers=H, json={"confirm_number": number if confirm is None else confirm, "entry_version": version})

    def test_delete_blank_team_in_scored_tournament(self):
        ja, _ = self.login("111111")
        self.assertEqual(ja.put(f"/api/t/{self.slug}/ceremony", headers=H, json=self.publication(ja)).status_code, 200)
        before = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(before["cells"]["101|RG1"], 200)
        removed = self.remove_team(self.admin)
        self.assertEqual(removed.status_code, 200, removed.text)
        after = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(after["cells"], before["cells"])
        self.assertEqual(after["rev"], before["rev"])
        self.assertEqual([t["number"] for t in after["teams"]], [101])
        self.assertGreater(after["meta_rev"], before["meta_rev"])
        self.assertFalse(after["tournament"]["ceremony_finalized"])
        event = next(x for x in ja.get(f"/api/t/{self.slug}/audit").json() if x['field'] == 'TEAM_DELETED')
        self.assertEqual(json.loads(event['old'])['name'], 'Bravo')
        self.assertEqual(self.remove_team(self.admin).status_code, 404)

    def test_deletion_blocks_any_entered_data_including_zero(self):
        ja, _ = self.login("111111")
        cases = [('RG1', 0), ('IP0', 0), ('GP1', 0), ('NOTE', 'Note'), ('IPC', 'Comment'), ('CVG', 'Feedback'), ('AWARD', 'Champions 2nd Place'), ('ADV', 'No'), ('CANDB', 'Yes')]
        for field, value in cases:
            self.assertEqual(self.put(ja, {"team": 202, "field": field, "value": value}).status_code, 200)
            state = ja.get(f"/api/t/{self.slug}/state").json()
            blocked = self.remove_team(self.admin)
            self.assertEqual(blocked.status_code, 409, field)
            self.assertIn('entered data', blocked.json()['detail'])
            self.assertEqual(ja.get(f"/api/t/{self.slug}/state").json(), state)
            self.assertEqual(self.put(ja, {"team": 202, "field": field, "value": None}).status_code, 200)
        self.assertEqual(self.remove_team(self.admin).status_code, 200)
        self.assertFalse(self.app.db.execute('select 1 from cells where slug=? and team=202', (self.slug,)).fetchone())

    def test_deletion_permissions_confirmation_and_archive(self):
        emcee = self.enable_emcee()
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        for client in (emcee, judge, ja):
            self.assertEqual(self.remove_team(client).status_code, 403)
        self.assertEqual(self.remove_team(self.admin, confirm=101).status_code, 400)
        self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/archive", headers=H, json={'archived': True}).status_code, 200)
        self.assertEqual(self.remove_team(self.admin).status_code, 409)

    def test_readding_number_rejects_old_edits_and_old_delete(self):
        ja, _ = self.login("111111")
        self.assertEqual(self.remove_team(self.admin).status_code, 200)
        # A queued score for a now-removed team requests a refresh, never recreates it.
        self.assertEqual(self.put(ja, {'team': 202, 'field': 'RG1', 'value': 123}).status_code, 409)
        added = self.admin.post(f"/api/t/{self.slug}/teams", headers=H, json={'number': 202, 'name': 'Replacement', 'division': 'D2'})
        self.assertEqual(added.status_code, 200)
        self.assertEqual(added.json()['team']['entry_version'], 2)
        self.assertEqual(self.remove_team(self.admin).status_code, 409)
        # The entire stale batch is refused; another team's queued edit can then be retried alone.
        stale = [{'team': 101, 'field': 'RG1', 'value': 201, 'entry_version': 1}, {'team': 202, 'field': 'RG1', 'value': 123, 'entry_version': 1}]
        self.assertEqual(self.put(ja, *stale).status_code, 409)
        state = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(state['cells']['101|RG1'], 200)
        self.assertNotIn('202|RG1', state['cells'])
        self.assertEqual(self.put(ja, stale[0]).status_code, 200)
        self.assertEqual(self.put(ja, {'team': 202, 'field': 'RG1', 'value': 124, 'entry_version': 2}).status_code, 200)
        self.assertEqual(self.remove_team(self.admin, version=2).status_code, 409)
        self.assertEqual(self.put(ja, {'team': 202, 'field': 'RG1', 'value': None, 'entry_version': 2}).status_code, 200)
        self.assertEqual(self.remove_team(self.admin, version=2).status_code, 200)
        again = self.admin.post(f"/api/t/{self.slug}/teams", headers=H, json={'number': 202, 'name': 'Third entry', 'division': 'D2'})
        self.assertEqual(again.json()['team']['entry_version'], 3)

    def setup_awards(self, client, awards, revision=None):
        if revision is None:
            revision = client.get(f"/api/t/{self.slug}/state").json()["meta_rev"]
        return client.put(f"/api/t/{self.slug}/awards", headers=H, json={"source_meta_rev": revision, "awards": awards})

    def test_add_team_preserves_scores_and_syncs_room_clients(self):
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        self.schedule(ja, [{"team": 101, "room": "Room A"}])
        self.assertEqual(judge.put(f"/api/t/{self.slug}/myroom", headers=H, json={"room": "Room A"}).status_code, 200)
        before = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(ja.put(f"/api/t/{self.slug}/ceremony", headers=H, json=self.publication(ja)).status_code, 200)
        body = {"number": 303, "name": "  New Robots  ", "coach": " Coach ", "division": "D1", "room": "Room A", "slot": "10:00", "pod": 2}
        added = self.admin.post(f"/api/t/{self.slug}/teams", headers=H, json=body)
        self.assertEqual(added.status_code, 200, added.text)
        self.assertEqual(added.json()["team"]["name"], "New Robots")
        after = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(after["cells"], before["cells"])
        self.assertEqual(after["rev"], before["rev"])
        self.assertGreater(after["meta_rev"], before["meta_rev"])
        self.assertFalse(after["tournament"]["ceremony_finalized"])
        self.assertEqual({t["number"] for t in judge.get(f"/api/t/{self.slug}/state").json()["teams"]}, {101, 303})
        self.assertEqual(self.admin.post(f"/api/t/{self.slug}/teams", headers=H, json=body).status_code, 409)
        self.assertEqual(len(ja.get(f"/api/t/{self.slug}/state").json()["teams"]), 3)

    def test_management_permissions_and_team_validation(self):
        emcee = self.enable_emcee()
        ja, _ = self.login("111111")
        judge, _ = self.login("222222")
        body = {"number": 303, "name": "New", "division": "D1"}
        for client in (emcee, judge):
            self.assertEqual(client.post(f"/api/t/{self.slug}/teams", headers=H, json=body).status_code, 403)
            self.assertEqual(self.setup_awards(client, [{"id": "J_AWD_CHAMP", "counts": {"D1_count": 2}}], 0).status_code, 403)
        self.assertEqual(ja.post(f"/api/t/{self.slug}/teams", headers=H, json=body).status_code, 403)
        self.assertEqual(len(ja.get(f"/api/t/{self.slug}/state").json()["teams"]), 2)
        for patch in ({"name": " "}, {"division": ""}, {"division": "D3"}, {"number": 0}, {"number": True}, {"pod": 0}):
            r = self.admin.post(f"/api/t/{self.slug}/teams", headers=H, json={**body, **patch})
            self.assertIn(r.status_code, (400, 422), patch)

    def test_awards_increase_updates_dropdown_without_losing_assignments(self):
        ja, _ = self.login("111111")
        self.put(ja, {"team": 101, "field": "AWARD", "value": "Champions 1st Place"})
        before = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(ja.put(f"/api/t/{self.slug}/ceremony", headers=H, json=self.publication(ja)).status_code, 200)
        r = self.setup_awards(ja, [{"id": "J_AWD_CHAMP", "counts": {"D1_count": 2}}])
        self.assertEqual(r.status_code, 200, r.text)
        after = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(after["cells"], before["cells"])
        self.assertFalse(after["tournament"]["ceremony_finalized"])
        self.assertGreater(after["meta_rev"], before["meta_rev"])
        config = after["tournament"]["config"]
        self.assertIn("Champions 2nd Place", self.app.award_labels(config, "D1"))
        self.assertEqual(config["AWARDS"][0]["ScriptTagD1"], "A")
        self.assertEqual(config["INFO"], before["tournament"]["config"]["INFO"])
        self.assertEqual(self.put(ja, {"team": 101, "field": "AWARD", "value": "Champions 2nd Place"}).status_code, 200)

    def test_award_setup_conflicts_and_atomic_validation(self):
        ja, _ = self.login("111111")
        old = ja.get(f"/api/t/{self.slug}/state").json()
        valid = {"id": "J_AWD_CHAMP", "counts": {"D1_count": 2}}
        bad_changes = [
            {"id": "missing", "counts": {"D1_count": 2}},
            {"id": "J_AWD_CHAMP", "counts": {"TournCount": 2}},
            {"id": "J_AWD_CHAMP", "counts": {"D1_count": -1}},
            {"id": "J_AWD_CHAMP", "counts": {"D1_count": 3}},
            {"id": "J_AWD_CHAMP", "counts": {"D1_count": 2}, "labels": ["same", "same"]},
            {"id": "J_AWD_CHAMP", "counts": {"D1_count": True}},
        ]
        for change in bad_changes:
            response = self.setup_awards(ja, [change])
            self.assertIn(response.status_code, (400, 422), response.text)
        self.assertEqual(self.setup_awards(ja, [valid, {"id": "missing", "counts": {"TournCount": 1}}]).status_code, 400)
        after = ja.get(f"/api/t/{self.slug}/state").json()
        self.assertEqual(after["tournament"]["config"], old["tournament"]["config"])
        self.assertEqual(after["meta_rev"], old["meta_rev"])
        self.assertEqual(self.setup_awards(ja, [valid]).status_code, 200)
        self.assertEqual(self.setup_awards(ja, [{"id": "J_AWD_CHAMP", "counts": {"D1_count": 0}}], old["meta_rev"]).status_code, 409)

    def test_allocations_cannot_orphan_assigned_awards(self):
        ja, _ = self.login("111111")
        self.put(ja, {"team": 202, "field": "AWARD", "value": "Champions 2nd Place"})
        reduced = {"id": "J_AWD_CHAMP", "counts": {"D2_count": 1}}
        self.assertEqual(self.setup_awards(ja, [reduced]).status_code, 409)
        renamed = {"id": "J_AWD_CHAMP", "counts": {"D2_count": 2}, "labels": ["New first", "New second"]}
        self.assertEqual(self.setup_awards(ja, [renamed]).status_code, 409)
        moved = [{"id": "J_AWD_CHAMP", "counts": {"D2_count": 2}, "labels": ["Champions 1st Place", "New second"]}, {"id": "J_AWD_Judges", "counts": {"TournCount": 1}, "labels": ["Champions 2nd Place", "Judges 2"]}]
        self.assertEqual(self.setup_awards(ja, moved).status_code, 409)
        self.put(ja, {"team": 202, "field": "AWARD", "value": None})
        self.assertEqual(self.setup_awards(ja, [reduced]).status_code, 200)
        self.assertEqual(self.put(ja, {"team": 202, "field": "AWARD", "value": "Champions 2nd Place"}).status_code, 400)

    def test_shared_judges_allocation_counts_repeated_labels(self):
        ja, _ = self.login("111111")
        update = {"id": "J_AWD_Judges", "counts": {"TournCount": 2}}
        self.assertEqual(self.setup_awards(ja, [update]).status_code, 200)
        self.put(ja, {"team": 101, "field": "AWARD", "value": "Judges 1"}, {"team": 202, "field": "AWARD", "value": "Judges 1"})
        self.assertEqual(self.setup_awards(ja, [{"id": "J_AWD_Judges", "counts": {"TournCount": 1}}]).status_code, 409)

    def test_single_division_management_and_new_labels(self):
        config = json.loads(json.dumps(CONFIG))
        config["INFO"].update(tournament_short_name="Single", using_divisions=False, ojs_files=[{"division": "D2", "filename": "single.xlsm"}])
        for award in config["AWARDS"]:
            award["TournCount"] = 1
            award["ScriptTagNoDiv"] = award["ID"]
        created = self.admin.post("/api/admin/tournaments", headers=H, json={"config": config, "teams": [TEAMS[1]], "ja_pin": "111111", "judge_pin": "222222"})
        self.assertEqual(created.status_code, 200)
        base = '/api/t/' + created.json()["slug"]
        self.assertEqual(self.admin.post(base + '/teams', headers=H, json={"number": 303, "name": "New", "division": "D1"}).status_code, 400)
        self.assertEqual(self.admin.post(base + '/teams', headers=H, json={"number": 303, "name": "New", "division": "D2"}).status_code, 200)
        revision = self.admin.get(base + '/state').json()["meta_rev"]
        response = self.admin.put(base + '/awards', headers=H, json={"source_meta_rev": revision, "awards": [{"id": "J_AWD_CHAMP", "counts": {"TournCount": 3}, "labels": ["First", "Second", "Third"]}]})
        self.assertEqual(response.status_code, 200, response.text)
        state = self.admin.get(base + '/state').json()
        self.assertEqual(self.app.award_labels(state["tournament"]["config"], 'D2') & {"First", "Second", "Third"}, {"First", "Second", "Third"})

    def publication(self, ja):
        state = ja.get(f"/api/t/{self.slug}/state").json()
        return {"html": "<!doctype html><h1>Closing ceremony</h1><p>Welcome!</p>", "name": "ceremony.html",
                "source_rev": state["rev"], "source_meta_rev": state["meta_rev"], "generation": state["tournament"]["generation"]}

    def test_emcee_waits_and_has_no_scoring_access(self):
        emcee = self.enable_emcee()
        self.assertEqual(emcee.get("/api/me").json()["role"], "emcee")
        base = f"/api/t/{self.slug}"
        self.assertFalse(emcee.get(base + "/ceremony/status").json()["ready"])
        waiting = emcee.get(base + "/ceremony")
        self.assertEqual(waiting.status_code, 409)
        self.assertIn("Judge Advisor hasn't finished", waiting.json()["detail"])
        for path in ("/state", "/changes?since=0", "/audit", "/rooms"):
            self.assertEqual(emcee.get(base + path).status_code, 403, path)
        self.assertEqual(emcee.get("/api/admin/tournaments").status_code, 403)
        self.assertEqual(self.put(emcee, {"team": 101, "field": "IP0", "value": 4}).status_code, 403)
        self.assertEqual(emcee.put(base + "/settings", headers=H, json={"dual_emcee": True}).status_code, 403)
        ja, _ = self.login("111111")
        body = self.publication(ja)
        judge, _ = self.login("222222")
        for client in (emcee, judge):
            self.assertEqual(client.put(base + "/ceremony", headers=H, json=body).status_code, 403)
            self.assertEqual(client.delete(base + "/ceremony", headers=H).status_code, 403)
        self.assertEqual(judge.get(base + "/ceremony").status_code, 403)
        self.assertEqual(emcee.get("/api/t/other/ceremony").status_code, 404)

    def test_ceremony_publish_invalidation_and_withdrawal(self):
        emcee = self.enable_emcee()
        ja, _ = self.login("111111")
        base = f"/api/t/{self.slug}/ceremony"
        body = self.publication(ja)
        self.assertEqual(ja.put(base, headers=H, json=body).status_code, 200)
        self.assertEqual(emcee.get(base).json()["html"], body["html"])
        self.assertTrue(emcee.get(base + "/status").json()["ready"])
        self.assertTrue(ja.get(f"/api/t/{self.slug}/state").json()["tournament"]["ceremony_finalized"])
        self.assertEqual(self.put(ja, {"team": 101, "field": "RG1", "value": 201}).status_code, 200)
        self.assertEqual(emcee.get(base).status_code, 409)
        self.assertEqual(ja.put(base, headers=H, json=body).status_code, 409)
        body = self.publication(ja)
        self.assertEqual(ja.put(base, headers=H, json=body).status_code, 200)
        self.assertEqual(ja.put(f"/api/t/{self.slug}/teams/101", headers=H, json={"name": "Renamed"}).status_code, 200)
        self.assertEqual(emcee.get(base).status_code, 409)
        self.assertEqual(ja.put(base, headers=H, json=body).status_code, 409)
        self.assertEqual(ja.put(base, headers=H, json=self.publication(ja)).status_code, 200)
        self.assertEqual(ja.delete(base, headers=H).status_code, 200)
        self.assertEqual(emcee.get(base).status_code, 409)

    def test_clearing_practice_invalidates_ceremony(self):
        emcee = self.enable_emcee()
        ja, _ = self.login("111111")
        base = f"/api/t/{self.slug}"
        body = self.publication(ja)
        self.assertEqual(ja.put(base + "/ceremony", headers=H, json=body).status_code, 200)
        self.assertEqual(ja.post(base + "/practice/clear", headers=H, json={"confirm": "CLEAR"}).status_code, 200)
        self.assertEqual(emcee.get(base + "/ceremony").status_code, 409)
        self.assertEqual(ja.put(base + "/ceremony", headers=H, json=body).status_code, 409)

    def test_emcee_pin_distinct_and_change_revokes_sessions(self):
        for other in ("111111", "222222"):
            self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/pins", headers=H, json={"emcee_pin": other}).status_code, 400)
        emcee = self.enable_emcee()
        self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/pins", headers=H, json={"ja_pin": "333333"}).status_code, 400)
        self.assertEqual(self.admin.put(f"/api/admin/tournaments/{self.slug}/pins", headers=H, json={"emcee_pin": "444444"}).status_code, 200)
        self.assertEqual(emcee.get("/api/me").status_code, 401)
        self.assertEqual(self.login("333333")[1].status_code, 401)
        self.assertEqual(self.login("444444")[1].json()["role"], "emcee")

    def test_new_tournament_emcee_pin_and_cross_tournament_access(self):
        config = json.loads(json.dumps(CONFIG))
        config["INFO"]["tournament_short_name"] = "Other"
        body = {"config": config, "teams": TEAMS, "ja_pin": "111111", "judge_pin": "222222", "emcee_pin": "111111"}
        self.assertEqual(self.admin.post("/api/admin/tournaments", headers=H, json=body).status_code, 400)
        body["emcee_pin"] = "333333"
        created = self.admin.post("/api/admin/tournaments", headers=H, json=body)
        self.assertEqual(created.status_code, 200)
        other = created.json()["slug"]
        emcee = self.client()
        self.assertEqual(emcee.post("/api/login", json={"slug": other, "pin": "333333"}).json()["role"], "emcee")
        self.assertEqual(emcee.get(f"/api/t/{self.slug}/ceremony/status").status_code, 403)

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
