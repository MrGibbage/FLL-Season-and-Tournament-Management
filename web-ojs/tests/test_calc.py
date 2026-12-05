"""Web OJS calculations must match Excel's saved results for a scored tournament.

Uses the ignored local Dunford fixture, like the other integration tests, and
skips when it or Node is absent. Run: python -m unittest web-ojs/tests/test_calc.py
"""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from modules.tournament_assets import read_embedded_config  # noqa: E402

FIXTURE = ROOT / "tournaments" / "Dunford"
IP = ['Identify - Define', 'Identify - Research (CV)', 'Design - Plan', 'Design - Teamwork (CV)', 'Create - Innovation (CV)', 'Create - Model', 'Iterate - Sharing', 'Iterate - Improvement', 'Communicate - Impact (CV)', 'Communicate - Fun (CV)']
RD = ['Identify - Strategy', 'Identify - Research (CV)', 'Design - Ideas (CV)', 'Design - Building/Coding', 'Create - Attachments', 'Create - Code/ Sensors', 'Iterate - Testing', 'Iterate - Improvements (CV)', 'Communicate - Impact (CV)', 'Communicate - Fun (CV)']


def table_rows(book, sheet, name):
    ws = book[sheet]
    ref = ws.tables[name].ref
    rows = [[c.value for c in row] for row in ws[ref]]
    headers = [str(h) for h in rows[0]]
    return [dict(zip(headers, r)) for r in rows[1:] if r[0] is not None]


def extract(workbooks):
    """Inputs as web OJS cells, plus Excel's cached results for comparison."""
    teams, cells, excel, config = [], {}, {}, None
    for path in workbooks:
        formulas = openpyxl.load_workbook(path, keep_vba=True)
        values = openpyxl.load_workbook(path, data_only=True)
        config = config or read_embedded_config(formulas)[2]
        division = formulas["_TOAST_Config"]["B2"].value or ""
        for r in table_rows(values, "Team and Program Information", "OfficialTeamList"):
            teams.append({"number": r["Team #"], "name": r["Team Name"], "coach": r["Coach Name"] or "", "pod": r["Pod Number"], "division": division})

        def put(team, field, value):
            if value is not None and value != "":
                cells[f"{team}|{field}"] = value

        for r in table_rows(values, "Robot Game Scores", "RobotGameScores"):
            for i in (1, 2, 3):
                put(r["Team #"], f"RG{i}", r[f"Robot Game {i} Score"])
        for area, sheet, name, headers in (("IP", "Innovation Project Input", "InnovationProjectResults", IP), ("RD", "Robot Design Input", "RobotDesignResults", RD)):
            for r in table_rows(values, sheet, name):
                for i, h in enumerate(headers):
                    put(r["Team #"], f"{area}{i}", r[h])
        cv = {r["Team #"]: r for r in table_rows(values, "Core Values Input", "CoreValuesResults")}
        for team, r in cv.items():
            for i in (1, 2, 3):
                put(team, f"GP{i}", r[f"Gracious Professionalism {i}"])
        excel[division] = {}
        for r in table_rows(values, "Results and Rankings", "TournamentData"):
            put(r["Team #"], "AWARD", r["Award"])
            put(r["Team #"], "ADV", r["Advance?"])
            excel[division][r["Team #"]] = {
                "rgMax": r["Max Robot Game Score"], "rgRank": r["Robot Game Rank"],
                "cvRank": r["Core Values Rank"], "ipRank": r["Innovation Project Rank"], "rdRank": r["Robot Design Rank"],
                "champScore": r["Champion's Score"], "champRank": r["Champion's Rank"],
                "cvScore": r["Core Values Score"], "ipScore": r["Innovattion Project Score"], "rdScore": r["Robot Design Score"],
                "gpTotal": cv[r["Team #"]]["Gracious Professionalism Total"],
            }
    state = {"tournament": {"config": config, "dual_emcee": False}, "teams": teams, "cells": cells}
    return {"state": state, "excel": excel}


@unittest.skipUnless(shutil.which("node"), "Node.js is required")
@unittest.skipUnless(FIXTURE.exists(), "local Dunford fixture is absent")
class WebOjsCalcTest(unittest.TestCase):
    def test_matches_excel_and_toast(self):
        fixture = extract(sorted(FIXTURE.glob("*.xlsm")))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fixture.json"
            path.write_text(json.dumps(fixture, default=str), encoding="utf-8")
            out = subprocess.run(["node", str(Path(__file__).with_name("check_calc.mjs")), str(path)], capture_output=True, text=True)
        self.assertEqual(out.returncode, 0, out.stderr)
        result = json.loads(out.stdout)
        self.assertGreater(result["teams"], 0)
        self.assertEqual(result["mismatches"], [], "web OJS differs from Excel's saved values")
        self.assertGreater(result["calculationChecks"], 0)
        self.assertEqual(result["calculationIssues"], [], "browser-TOAST disagrees with web OJS values")
        self.assertEqual(result["errors"], [], "browser-TOAST validation errors")


if __name__ == "__main__":
    unittest.main()
