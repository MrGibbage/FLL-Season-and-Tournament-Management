"""Web OJS API: stores tournament inputs, enforces scoring rules, handles PIN logins.

All scores, ranks and award checks are computed in the browser (web/calc.js and
browser-TOAST's engine). The server stores only what people enter, one "cell" per
team and field, with a tournament-wide revision number that clients poll.
"""
import hashlib
import hmac
import json
import os
import random
import re
import secrets
import sqlite3
import threading
import time
from collections import defaultdict, deque

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, Field

DB_PATH = os.environ.get("OJS_DB", "/data/ojs.sqlite3")
COOKIE = "ojs_session"
SESSION_SECONDS = 36 * 3600
SECURE_COOKIE = os.environ.get("OJS_INSECURE_COOKIE") != "1"

SCHEMA = """
create table if not exists settings(key text primary key, value text not null);
create table if not exists tournaments(
  slug text primary key, name text not null, config text not null,
  dual_emcee integer not null default 0, ja_pin text not null, judge_pin text not null,
  archived integer not null default 0, rev integer not null default 0, created_at real not null);
create table if not exists teams(
  slug text not null references tournaments(slug) on delete cascade,
  number integer not null, name text not null, coach text not null default '',
  pod integer, division text not null default '', primary key(slug, number));
create table if not exists cells(
  slug text not null, team integer not null, field text not null, value text,
  rev integer not null, updated_at real not null, updated_by text not null,
  primary key(slug, team, field),
  foreign key(slug, team) references teams(slug, number) on delete cascade);
create index if not exists cells_rev on cells(slug, rev);
create table if not exists audit(
  id integer primary key, slug text not null, ts real not null, actor text not null,
  team integer, field text not null, old text, new text);
create table if not exists sessions(
  token_hash text primary key, role text not null, slug text, label text not null, expires real not null);
"""

_lock = threading.Lock()


def connect():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("pragma journal_mode=wal")
    conn.execute("pragma foreign_keys=on")
    conn.execute("pragma busy_timeout=5000")
    conn.executescript(SCHEMA)
    # Columns added after the first deployment.
    columns = {r["name"] for r in conn.execute("pragma table_info(tournaments)")}
    if "generation" not in columns:
        conn.execute("alter table tournaments add column generation integer not null default 1")
    if "practice" not in columns:
        conn.execute("alter table tournaments add column practice integer not null default 0")
    # Judging rooms: each team is judged in one room at one time; a judge's session remembers its room.
    if "room" not in {r["name"] for r in conn.execute("pragma table_info(teams)")}:
        conn.execute("alter table teams add column room text not null default ''")
        conn.execute("alter table teams add column slot text not null default ''")
    if "room" not in {r["name"] for r in conn.execute("pragma table_info(sessions)")}:
        conn.execute("alter table sessions add column room text")
    return conn


db = connect()
app = FastAPI(title="Web OJS", docs_url=None, redoc_url=None, openapi_url=None)


# ---------------------------------------------------------------- secrets
def hash_secret(secret: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(secret.encode(), salt=salt, n=2**14, r=8, p=1)
    return "scrypt$" + salt.hex() + "$" + digest.hex()


def check_secret(secret: str, stored: str) -> bool:
    try:
        _, salt, digest = stored.split("$")
    except ValueError:
        return False
    test = hashlib.scrypt(secret.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
    return hmac.compare_digest(test.hex(), digest)


def valid_pin(pin: str) -> bool:
    return 6 <= len(pin) <= 64 and not pin.isspace()


# ---------------------------------------------------------------- rate limits
_failures: dict[str, deque] = defaultdict(deque)
WINDOW, PER_IP, PER_TARGET = 900, 10, 40


def throttle(*keys: str):
    now = time.time()
    for key in keys:
        q = _failures[key]
        while q and q[0] < now - WINDOW:
            q.popleft()
        limit = PER_IP if key.startswith("ip:") else PER_TARGET
        if len(q) >= limit:
            raise HTTPException(429, "Too many attempts. Wait 15 minutes and try again.")


def record_failure(*keys: str):
    for key in keys:
        _failures[key].append(time.time())


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


# ---------------------------------------------------------------- sessions
class Session(BaseModel):
    role: str  # admin | ja | judge
    slug: str | None
    label: str
    room: str | None = None  # judges: the judging room they picked


def start_session(response: Response, role: str, slug: str | None, label: str):
    token = secrets.token_urlsafe(32)
    with _lock:
        db.execute("delete from sessions where expires < ?", (time.time(),))
        db.execute("insert into sessions(token_hash, role, slug, label, expires) values(?,?,?,?,?)", (hashlib.sha256(token.encode()).hexdigest(), role, slug, label, time.time() + SESSION_SECONDS))
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True, secure=SECURE_COOKIE, samesite="strict", path="/")


def current_session(request: Request) -> Session:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Sign in first.")
    row = db.execute("select * from sessions where token_hash=? and expires>?", (hashlib.sha256(token.encode()).hexdigest(), time.time())).fetchone()
    if not row:
        raise HTTPException(401, "Your session has expired. Sign in again.")
    # Mutating requests must come from our own scripts (CSRF defence with SameSite=Strict).
    if request.method not in ("GET", "HEAD") and request.headers.get("x-ojs") != "1":
        raise HTTPException(403, "Missing request header.")
    return Session(role=row["role"], slug=row["slug"], label=row["label"], room=row["room"])


def require_admin(s: Session = Depends(current_session)) -> Session:
    if s.role != "admin":
        raise HTTPException(403, "Tournament administrators only.")
    return s


def tournament_access(slug: str, s: Session, roles=("ja", "judge")) -> sqlite3.Row:
    t = db.execute("select * from tournaments where slug=?", (slug,)).fetchone()
    if not t:
        raise HTTPException(404, "No such tournament.")
    if s.role != "admin" and (s.slug != slug or s.role not in roles):
        raise HTTPException(403, "You do not have access to this.")
    return t


# ---------------------------------------------------------------- field rules
RUBRIC = re.compile(r"^(IP|RD)\d$")
ROUND = re.compile(r"^(RG|GP)[123]$")
# NOTE: JA notes. IPC/RDC: area comments. IPX0-9/RDX0-9: "How has the team exceeded?" for a criterion
# scored 4. CVG/IPG/RDG and CVT/IPT/RDT: the feedback page's "Great job" and "Think about" boxes.
TEXT_FIELDS = {"NOTE": 2000, "IPC": 4000, "RDC": 4000, "CVG": 4000, "CVT": 4000, "IPG": 4000, "IPT": 4000, "RDG": 4000, "RDT": 4000,
               **{f"{a}X{i}": 1000 for a in ("IP", "RD") for i in range(10)}}
# Award candidate ticks from the feedback page: Breakthrough, Rising All-Star, Motivate.
CANDIDATE_FIELDS = ("CANDB", "CANDR", "CANDM")
JUDGE_FIELDS = re.compile(r"^(IP\d|RD\d|IPC|RDC|IPX\d|RDX\d|CVG|CVT|IPG|IPT|RDG|RDT|CANDB|CANDR|CANDM)$")


def award_labels(config: dict, division: str) -> set[str]:
    info, out = config["INFO"], set()
    for a in config["AWARDS"]:
        if a["ID"] in ("P_AWD_RG", "ADV"):
            continue
        count = a.get(f"{division}_count", 0) if info.get("using_divisions") and a.get("DivAwd") else a.get("TournCount", 0)
        out.update((a.get("Labels") or [])[:count])
    return out


def check_value(field: str, value, config: dict, division: str):
    """Return the value to store (None clears the cell) or raise a 400 with a reason."""
    if value is None or value == "":
        return None
    whole = isinstance(value, int) and not isinstance(value, bool)
    if RUBRIC.match(field):
        if whole and 0 <= value <= 4:
            return value
        raise HTTPException(400, "Rubric scores are whole numbers from 0 to 4.")
    if ROUND.match(field):
        if field.startswith("GP"):
            if whole and value in (0, 2, 3, 4):
                return value
            raise HTTPException(400, "Gracious Professionalism scores are 0, 2, 3 or 4.")
        top = config["INFO"].get("robot_game_max_score", 530)
        if whole and 0 <= value <= top:
            return value
        raise HTTPException(400, f"Robot game scores are whole numbers from 0 to {top}.")
    if field == "AWARD":
        if isinstance(value, str) and value in award_labels(config, division):
            return value
        raise HTTPException(400, "That award is not allocated to this division.")
    if field == "ADV":
        if value in ("Yes", "No", "Alt"):
            return value
        raise HTTPException(400, "Advance must be Yes, No or Alt.")
    if field in CANDIDATE_FIELDS:
        if value == "Yes":
            return value
        raise HTTPException(400, "An award candidate is ticked (Yes) or blank.")
    if field in TEXT_FIELDS:
        if isinstance(value, str) and len(value) <= TEXT_FIELDS[field]:
            return value
        raise HTTPException(400, f"Text is limited to {TEXT_FIELDS[field]} characters.")
    raise HTTPException(400, f"Unknown field {field}.")


# ---------------------------------------------------------------- public + login
class Login(BaseModel):
    slug: str
    pin: str = Field(max_length=64)


class AdminLogin(BaseModel):
    password: str = Field(max_length=200)


@app.get("/api/tournaments")
def list_tournaments():
    rows = db.execute("select slug, name, config from tournaments where archived=0 order by name").fetchall()
    return [{"slug": r["slug"], "name": r["name"], "date": json.loads(r["config"])["INFO"].get("tournament_date", "")} for r in rows]


@app.post("/api/login")
def login(body: Login, request: Request, response: Response):
    ip = "ip:" + client_ip(request)
    throttle(ip, "t:" + body.slug)
    t = db.execute("select * from tournaments where slug=? and archived=0", (body.slug,)).fetchone()
    role = None
    if t and check_secret(body.pin, t["ja_pin"]):
        role = "ja"
    elif t and check_secret(body.pin, t["judge_pin"]):
        role = "judge"
    if not role:
        record_failure(ip, "t:" + body.slug)
        raise HTTPException(401, "That PIN is not correct for this tournament.")
    start_session(response, role, body.slug, "Judge Advisor" if role == "ja" else "Judge")
    return {"role": role, "slug": body.slug}


@app.post("/api/admin/login")
def admin_login(body: AdminLogin, request: Request, response: Response):
    ip = "ip:" + client_ip(request)
    throttle(ip, "admin")
    row = db.execute("select value from settings where key='admin_password'").fetchone()
    if not row or not check_secret(body.password, row["value"]):
        record_failure(ip, "admin")
        raise HTTPException(401, "That password is not correct.")
    start_session(response, "admin", None, "Administrator")
    return {"role": "admin"}


@app.post("/api/logout")
def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE)
    if token:
        with _lock:
            db.execute("delete from sessions where token_hash=?", (hashlib.sha256(token.encode()).hexdigest(),))
    response.delete_cookie(COOKIE, path="/")
    return {"ok": True}


@app.get("/api/me")
def me(s: Session = Depends(current_session)):
    return s


# ---------------------------------------------------------------- tournament data
def room_filter(s: "Session") -> tuple[str, tuple]:
    """A judge who picked a room sees only that room's teams and their entries."""
    if s.role == "judge" and s.room is not None:
        return " and team in (select number from teams where slug=? and room=?)", (s.slug, s.room)
    return "", ()


def state_of(t: sqlite3.Row, s: "Session") -> dict:
    where, args = room_filter(s)
    team_where = " and room=?" if args else ""
    teams = [dict(r) for r in db.execute(f"select number, name, coach, pod, division, room, slot from teams where slug=?{team_where} order by division, number",
                                          (t["slug"], *args[1:]))]
    cells, revs = {}, {}
    for r in db.execute(f"select team, field, value, rev from cells where slug=?{where}", (t["slug"], *args)):
        key = f"{r['team']}|{r['field']}"
        revs[key] = r["rev"]
        if r["value"] is not None:
            cells[key] = json.loads(r["value"])
    meta_rev = db.execute("select value from settings where key=?", ("meta_rev:" + t["slug"],)).fetchone()
    return {
        "tournament": {"slug": t["slug"], "name": t["name"], "config": json.loads(t["config"]), "dual_emcee": bool(t["dual_emcee"]),
                       "generation": t["generation"], "practice": bool(t["practice"])},
        "teams": teams, "cells": cells, "revs": revs, "rev": t["rev"], "meta_rev": int(meta_rev["value"]) if meta_rev else 0,
    }


@app.get("/api/t/{slug}/state")
def get_state(slug: str, s: Session = Depends(current_session)):
    return state_of(tournament_access(slug, s), s)


@app.get("/api/t/{slug}/changes")
def get_changes(slug: str, since: int, s: Session = Depends(current_session)):
    t = tournament_access(slug, s)
    where, args = room_filter(s)
    rows = db.execute(f"select team, field, value, rev from cells where slug=? and rev>?{where} order by rev", (slug, since, *args)).fetchall()
    meta_rev = db.execute("select value from settings where key=?", ("meta_rev:" + slug,)).fetchone()
    return {
        "rev": t["rev"],
        "cells": [{"team": r["team"], "field": r["field"], "value": json.loads(r["value"]) if r["value"] else None, "rev": r["rev"]} for r in rows],
        # Team names and settings change rarely; a client reloads the full state when this moves past its rev.
        "meta_rev": int(meta_rev["value"]) if meta_rev else 0,
    }


class Change(BaseModel):
    team: int
    field: str = Field(max_length=10)
    value: int | str | None = None
    base_rev: int | None = None  # the rev the client saw for this cell; enables conflict detection


class Changes(BaseModel):
    changes: list[Change] = Field(max_length=500)
    # The tournament generation the edits were made in. Clearing a tournament starts a new
    # generation, so edits queued offline during training are refused instead of reappearing.
    generation: int | None = None


@app.put("/api/t/{slug}/cells")
def put_cells(slug: str, body: Changes, s: Session = Depends(current_session)):
    t = tournament_access(slug, s)
    config = json.loads(t["config"])
    team_rows = db.execute("select number, division, room from teams where slug=?", (slug,)).fetchall()
    divisions = {r["number"]: r["division"] for r in team_rows}
    rooms = {r["number"]: r["room"] for r in team_rows}
    applied, conflicts = [], []
    with _lock:
        current = db.execute("select rev, generation from tournaments where slug=?", (slug,)).fetchone()
        if body.generation is not None and body.generation != current["generation"]:
            raise HTTPException(409, "This tournament was cleared after these changes were made, so they were discarded.")
        rev = current["rev"]
        db.execute("begin immediate")
        try:
            for c in body.changes:
                if c.team not in divisions:
                    raise HTTPException(400, f"Team {c.team} is not in this tournament.")
                if s.role == "judge" and not JUDGE_FIELDS.match(c.field):
                    raise HTTPException(403, "Judges can enter rubric scores and comments only.")
                if s.role == "judge" and s.room is not None and rooms[c.team] != s.room:
                    raise HTTPException(403, f"Team {c.team} is not judged in {s.room}.")
                value = check_value(c.field, c.value, config, divisions[c.team])
                old = db.execute("select value, rev from cells where slug=? and team=? and field=?", (slug, c.team, c.field)).fetchone()
                old_value = json.loads(old["value"]) if old and old["value"] else None
                if old_value == value:
                    continue
                if c.base_rev is not None and old and old["rev"] > c.base_rev:
                    conflicts.append({"team": c.team, "field": c.field, "value": old_value, "rev": old["rev"]})
                    continue
                rev += 1
                encoded = None if value is None else json.dumps(value)
                db.execute(
                    "insert into cells values(?,?,?,?,?,?,?) on conflict(slug, team, field) do update set value=excluded.value, rev=excluded.rev, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                    (slug, c.team, c.field, encoded, rev, time.time(), s.label))
                db.execute("insert into audit(slug, ts, actor, team, field, old, new) values(?,?,?,?,?,?,?)",
                           (slug, time.time(), s.label, c.team, c.field, None if old_value is None else json.dumps(old_value), encoded))
                applied.append({"team": c.team, "field": c.field, "value": value, "rev": rev})
            db.execute("update tournaments set rev=? where slug=?", (rev, slug))
            db.execute("commit")
        except BaseException:
            db.execute("rollback")
            raise
    return {"rev": rev, "applied": applied, "conflicts": conflicts}


def bump_meta(slug: str, actor: str, field: str, team: int | None, old, new):
    """Record a roster/settings change; clients reload the full state when meta_rev moves."""
    with _lock:
        db.execute("insert into settings values(?, '1') on conflict(key) do update set value=cast(value as integer)+1", ("meta_rev:" + slug,))
        db.execute("insert into audit(slug, ts, actor, team, field, old, new) values(?,?,?,?,?,?,?)", (slug, time.time(), actor, team, field, json.dumps(old), json.dumps(new)))


class TeamName(BaseModel):
    name: str = Field(min_length=1, max_length=120)


@app.put("/api/t/{slug}/teams/{number}")
def rename_team(slug: str, number: int, body: TeamName, s: Session = Depends(current_session)):
    tournament_access(slug, s, roles=("ja",))
    row = db.execute("select name from teams where slug=? and number=?", (slug, number)).fetchone()
    if not row:
        raise HTTPException(404, "No such team.")
    with _lock:
        db.execute("update teams set name=? where slug=? and number=?", (body.name.strip(), slug, number))
    bump_meta(slug, s.label, "TEAM_NAME", number, row["name"], body.name.strip())
    return {"ok": True}


class Settings(BaseModel):
    dual_emcee: bool


@app.put("/api/t/{slug}/settings")
def put_settings(slug: str, body: Settings, s: Session = Depends(current_session)):
    t = tournament_access(slug, s, roles=("ja",))
    with _lock:
        db.execute("update tournaments set dual_emcee=? where slug=?", (int(body.dual_emcee), slug))
    bump_meta(slug, s.label, "DUAL_EMCEE", None, bool(t["dual_emcee"]), body.dual_emcee)
    return {"ok": True}


# ---------------------------------------------------------------- judging rooms
@app.get("/api/t/{slug}/rooms")
def get_rooms(slug: str, s: Session = Depends(current_session)):
    """Room names, with each room's teams and times, for the judges' room picker. No scores."""
    tournament_access(slug, s)
    rooms: dict[str, list] = {}
    for r in db.execute("select number, name, slot, room from teams where slug=? and room<>'' order by room, slot, number", (slug,)):
        rooms.setdefault(r["room"], []).append({"number": r["number"], "name": r["name"], "slot": r["slot"]})
    return [{"room": k, "teams": v} for k, v in rooms.items()]


class RoomPick(BaseModel):
    room: str | None = Field(default=None, max_length=40)


@app.put("/api/t/{slug}/myroom")
def pick_room(slug: str, body: RoomPick, request: Request, s: Session = Depends(current_session)):
    """A judge picks the room they are judging in (None: no room, when none are set up)."""
    tournament_access(slug, s, roles=("judge",))
    if body.room is not None and not db.execute("select 1 from teams where slug=? and room=?", (slug, body.room)).fetchone():
        raise HTTPException(404, "There is no judging room by that name.")
    label = f"Judge ({body.room})" if body.room else "Judge"
    with _lock:
        db.execute("update sessions set room=?, label=? where token_hash=?", (body.room, label, hashlib.sha256(request.cookies[COOKIE].encode()).hexdigest()))
    return Session(role=s.role, slug=s.slug, label=label, room=body.room)


class Slot(BaseModel):
    team: int
    room: str = Field(default="", max_length=40)
    slot: str = Field(default="", max_length=20)


class Schedule(BaseModel):
    entries: list[Slot] = Field(max_length=400)
    replace: bool = False  # True: teams not listed are taken out of their rooms


@app.put("/api/t/{slug}/schedule")
def put_schedule(slug: str, body: Schedule, s: Session = Depends(current_session)):
    """Set teams' judging rooms and times (the Judge Advisor, on the morning of the tournament)."""
    tournament_access(slug, s, roles=("ja",))
    known = {r["number"] for r in db.execute("select number from teams where slug=?", (slug,))}
    unknown = [e.team for e in body.entries if e.team not in known]
    if unknown:
        raise HTTPException(400, f"Not in this tournament: team {', '.join(map(str, unknown))}.")
    if len({e.team for e in body.entries}) != len(body.entries):
        raise HTTPException(400, "A team is listed more than once.")
    with _lock:
        db.execute("begin immediate")
        try:
            if body.replace:
                db.execute("update teams set room='', slot='' where slug=?", (slug,))
            db.executemany("update teams set room=?, slot=? where slug=? and number=?",
                           [(e.room.strip(), e.slot.strip(), slug, e.team) for e in body.entries])
            db.execute("commit")
        except BaseException:
            db.execute("rollback")
            raise
    bump_meta(slug, s.label, "SCHEDULE", body.entries[0].team if len(body.entries) == 1 else None, None,
              {"room": body.entries[0].room, "slot": body.entries[0].slot} if len(body.entries) == 1 else {"teams": len(body.entries), "replace": body.replace})
    return {"ok": True}


@app.get("/api/t/{slug}/audit")
def get_audit(slug: str, s: Session = Depends(current_session)):
    tournament_access(slug, s, roles=("ja",))
    rows = db.execute("select ts, actor, team, field, old, new from audit where slug=? order by id desc limit 2000", (slug,))
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- testing and training


def practice_scores(rng: random.Random, top: int) -> dict[str, int]:
    """Plausible scores for one team: a team "level" drives every area, so rankings spread out."""
    level = rng.uniform(1.6, 3.4)
    rubric = lambda: max(1, min(4, round(rng.gauss(level, 0.6))))  # noqa: E731
    robot_base = rng.uniform(0.15, 0.75) * top
    scores = {f"IP{i}": rubric() for i in range(10)}
    scores.update({f"RD{i}": rubric() for i in range(10)})
    for r in (1, 2, 3):
        scores[f"RG{r}"] = max(0, min(top, 5 * round(rng.gauss(robot_base, 0.12 * top) / 5)))
        scores[f"GP{r}"] = rng.choices([2, 3, 4], weights=[15, 70, 15])[0]
    return scores


class PracticeFill(BaseModel):
    overwrite: bool = False


@app.post("/api/t/{slug}/practice/random")
def practice_random(slug: str, body: PracticeFill, s: Session = Depends(current_session)):
    """Fill scores with random practice values (the OJS "Enter Random Scores" macro)."""
    t = tournament_access(slug, s, roles=("ja",))
    top = json.loads(t["config"])["INFO"].get("robot_game_max_score", 530)
    teams = [r["number"] for r in db.execute("select number from teams where slug=?", (slug,))]
    rng = random.Random()
    written = 0
    with _lock:
        existing = {(r["team"], r["field"]) for r in db.execute("select team, field from cells where slug=? and value is not null", (slug,))}
        rev = db.execute("select rev from tournaments where slug=?", (slug,)).fetchone()["rev"]
        db.execute("begin immediate")
        try:
            for team in teams:
                for field, value in practice_scores(rng, top).items():
                    if not body.overwrite and (team, field) in existing:
                        continue
                    rev += 1
                    written += 1
                    db.execute(
                        "insert into cells values(?,?,?,?,?,?,?) on conflict(slug, team, field) do update set value=excluded.value, rev=excluded.rev, updated_at=excluded.updated_at, updated_by=excluded.updated_by",
                        (slug, team, field, json.dumps(value), rev, time.time(), "Practice data"))
            db.execute("update tournaments set rev=?, practice=1 where slug=?", (rev, slug))
            db.execute("commit")
        except BaseException:
            db.execute("rollback")
            raise
    bump_meta(slug, s.label, "PRACTICE_RANDOM", None, None, {"scores": written, "overwrite": body.overwrite})
    return {"written": written}


class PracticeClear(BaseModel):
    confirm: str


@app.post("/api/t/{slug}/practice/clear")
def practice_clear(slug: str, body: PracticeClear, s: Session = Depends(current_session)):
    """Clear every score, comment, award, advancement choice and note, and the activity log
    (the OJS "Clear all scores" macro). Teams, names, PINs and settings are kept."""
    tournament_access(slug, s, roles=("ja",))
    if body.confirm != "CLEAR":
        raise HTTPException(400, "Type CLEAR to confirm.")
    with _lock:
        cleared = db.execute("select count(*) as n from cells where slug=? and value is not null", (slug,)).fetchone()["n"]
        db.execute("begin immediate")
        try:
            db.execute("delete from cells where slug=?", (slug,))
            db.execute("delete from audit where slug=?", (slug,))
            db.execute("update tournaments set rev=rev+1, generation=generation+1, practice=0 where slug=?", (slug,))
            db.execute("commit")
        except BaseException:
            db.execute("rollback")
            raise
    bump_meta(slug, s.label, "CLEARED", None, None, {"entries": cleared})
    return {"cleared": cleared}


# ---------------------------------------------------------------- administration
class TeamIn(BaseModel):
    number: int = Field(gt=0)
    name: str = Field(min_length=1, max_length=120)
    coach: str = Field(default="", max_length=120)
    pod: int | None = None
    division: str = Field(default="", pattern=r"^(|D1|D2)$")


class CellIn(BaseModel):
    team: int
    field: str
    value: int | str


class TournamentIn(BaseModel):
    config: dict
    teams: list[TeamIn] = Field(min_length=1, max_length=400)
    cells: list[CellIn] = Field(default=[], max_length=20000)
    ja_pin: str
    judge_pin: str
    dual_emcee: bool = False


def slug_for(config: dict) -> str:
    info = config.get("INFO") or {}
    raw = f"{info.get('season_year', '')}-{info.get('tournament_short_name', '')}".lower()
    slug = re.sub(r"[^a-z0-9]+", "-", raw).strip("-")
    if not slug or not info.get("tournament_long_name"):
        raise HTTPException(400, "The configuration has no tournament name.")
    return slug


@app.get("/api/admin/tournaments")
def admin_list(s: Session = Depends(require_admin)):
    rows = db.execute("select t.slug, t.name, t.archived, t.rev, (select count(*) from teams where slug=t.slug) as teams from tournaments t order by t.name")
    return [dict(r) for r in rows]


@app.post("/api/admin/tournaments")
def admin_create(body: TournamentIn, s: Session = Depends(require_admin)):
    if not isinstance(body.config.get("INFO"), dict) or not isinstance(body.config.get("AWARDS"), list):
        raise HTTPException(400, "The configuration needs INFO and AWARDS. Import a MAESTRO-generated OJS.")
    if not (valid_pin(body.ja_pin) and valid_pin(body.judge_pin)):
        raise HTTPException(400, "PINs must be at least 6 characters.")
    if body.ja_pin == body.judge_pin:
        raise HTTPException(400, "The Judge Advisor and judge PINs must differ.")
    slug = slug_for(body.config)
    if len({t.number for t in body.teams}) != len(body.teams):
        raise HTTPException(400, "Duplicate team numbers.")
    divisions = {t.number: t.division for t in body.teams}
    checked = []
    for c in body.cells:
        if c.team not in divisions:
            raise HTTPException(400, f"Score for unknown team {c.team}.")
        checked.append((c.team, c.field, check_value(c.field, c.value, body.config, divisions[c.team])))
    with _lock:
        if db.execute("select 1 from tournaments where slug=?", (slug,)).fetchone():
            raise HTTPException(409, f"A tournament named {slug} already exists. Delete it first to re-import.")
        db.execute("begin immediate")
        try:
            db.execute("insert into tournaments(slug, name, config, dual_emcee, ja_pin, judge_pin, rev, created_at) values(?,?,?,?,?,?,?,?)",
                       (slug, body.config["INFO"]["tournament_long_name"], json.dumps(body.config), int(body.dual_emcee),
                        hash_secret(body.ja_pin), hash_secret(body.judge_pin), 1, time.time()))
            db.executemany("insert into teams(slug, number, name, coach, pod, division) values(?,?,?,?,?,?)", [(slug, t.number, t.name.strip(), t.coach.strip(), t.pod, t.division) for t in body.teams])
            db.executemany("insert into cells values(?,?,?,?,?,?,?)",
                           [(slug, team, field, json.dumps(v), 1, time.time(), "Import") for team, field, v in checked if v is not None])
            db.execute("insert into audit(slug, ts, actor, field, new) values(?,?,?,?,?)", (slug, time.time(), s.label, "IMPORT", json.dumps({"teams": len(body.teams), "cells": len(checked)})))
            db.execute("commit")
        except BaseException:
            db.execute("rollback")
            raise
    return {"slug": slug}


class Pins(BaseModel):
    ja_pin: str | None = None
    judge_pin: str | None = None


@app.put("/api/admin/tournaments/{slug}/pins")
def admin_pins(slug: str, body: Pins, s: Session = Depends(require_admin)):
    t = tournament_access(slug, s)
    for pin in (body.ja_pin, body.judge_pin):
        if pin is not None and not valid_pin(pin):
            raise HTTPException(400, "PINs must be at least 6 characters.")
    with _lock:
        if body.ja_pin:
            db.execute("update tournaments set ja_pin=? where slug=?", (hash_secret(body.ja_pin), slug))
        if body.judge_pin:
            db.execute("update tournaments set judge_pin=? where slug=?", (hash_secret(body.judge_pin), slug))
        # Changing a PIN signs everyone out of that tournament.
        db.execute("delete from sessions where slug=?", (t["slug"],))
    return {"ok": True}


class Archive(BaseModel):
    archived: bool


@app.put("/api/admin/tournaments/{slug}/archive")
def admin_archive(slug: str, body: Archive, s: Session = Depends(require_admin)):
    tournament_access(slug, s)
    with _lock:
        db.execute("update tournaments set archived=? where slug=?", (int(body.archived), slug))
        if body.archived:
            db.execute("delete from sessions where slug=?", (slug,))
    return {"ok": True}


@app.delete("/api/admin/tournaments/{slug}")
def admin_delete(slug: str, s: Session = Depends(require_admin)):
    tournament_access(slug, s)
    with _lock:
        db.execute("delete from sessions where slug=?", (slug,))
        db.execute("delete from tournaments where slug=?", (slug,))
        db.execute("delete from audit where slug=?", (slug,))
        db.execute("delete from settings where key=?", ("meta_rev:" + slug,))
    return {"ok": True}


@app.get("/api/health")
def health():
    db.execute("select 1").fetchone()
    return {"ok": True}


# Local development only: serve the built site from the API process. In production Caddy serves it.
if os.environ.get("OJS_STATIC"):
    from fastapi.staticfiles import StaticFiles

    app.mount("/", StaticFiles(directory=os.environ["OJS_STATIC"], html=True), name="static")
