#!/usr/bin/env python3
"""CELLAR — a ferment / cure / age tracker with a temperature-aware readiness engine.

Single-file FastAPI + SQLite backend. No external services required.
Optional: point HA_URL/HA_TOKEN/HA_TEMP_ENTITY at Home Assistant to auto-log ambient temp.
"""
from __future__ import annotations

import json
import math
import os
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

DB_PATH = Path(os.environ.get("CELLAR_DB", "/data/cellar.db"))
STATIC = Path(__file__).parent / "static"

# ---------------------------------------------------------------- kinetics
REF_TEMP_C = 20.0   # style target days are defined at 20 C / 68 F
Q10 = 2.5           # microbial rate multiplier per +10 C


def f2c(f: float) -> float:
    return (f - 32.0) * 5.0 / 9.0


def rate_at(temp_f: float) -> float:
    """Relative fermentation rate vs the reference temperature."""
    return Q10 ** ((f2c(temp_f) - REF_TEMP_C) / 10.0)


# ---------------------------------------------------------------- styles
# target_days are days at 68F. ph_ready = the ceiling pH at which it is safe/done.
STYLES = {
    "sauerkraut": dict(label="Sauerkraut", category="veg", days=21, ph=4.0, salt=2.0,
                       icon="crock", note="2% salt by cabbage weight, submerged, 65-72F."),
    "kimchi": dict(label="Kimchi", category="veg", days=5, ph=4.2, salt=3.0,
                   icon="jar", note="Brine the cabbage first; ferment cool to keep it crunchy."),
    "hot-sauce": dict(label="Hot sauce", category="veg", days=30, ph=3.6, salt=3.0,
                      icon="flask", note="Mash or brine. 3% salt, keep the cap weighted."),
    "pickles": dict(label="Pickles", category="veg", days=10, ph=4.0, salt=3.5,
                    icon="jar", note="Fresh dill + tannin. 3.5% brine keeps them firm."),
    "kvass": dict(label="Kvass / beet", category="drink", days=4, ph=4.0, salt=1.0,
                  icon="bottle", note="Drinkable in days at room temp. Burp daily."),
    "kombucha": dict(label="Kombucha", category="drink", days=9, ph=3.2, salt=0.0,
                     icon="bottle", note="1F until it tastes right, then bottle for carbonation."),
    "yogurt": dict(label="Yogurt", category="dairy", days=1, ph=4.6, salt=0.0,
                   icon="pot", note="110F for 8-12h. Cool before you stir."),
    "cheese": dict(label="Cheese / curds", category="dairy", days=30, ph=5.2, salt=2.0,
                   icon="wheel", note="Press, brine, then age cold. 50-55F and 85% RH."),
    "cure": dict(label="Cure / charcuterie", category="meat", days=21, ph=5.3, salt=2.5,
                 icon="hook", note="Equilibrium cure: 2.5% salt + 0.25% cure #2 by weight."),
    "garum": dict(label="Garum / fish sauce", category="meat", days=180, ph=5.0, salt=20.0,
                  icon="flask", note="20%+ salt, warm, stir daily. Long haul."),
    "starter": dict(label="Sourdough starter", category="culture", days=7, ph=4.3, salt=0.0,
                    icon="pot", note="Feed 1:1:1 daily until it doubles reliably."),
    "koji": dict(label="Koji", category="culture", days=2, ph=0.0, salt=0.0,
                 icon="tray", note="30C / 86F and 90%+ RH. Hold 42-48h, stir at 24h."),
    "vinegar": dict(label="Vinegar mother", category="culture", days=30, ph=3.0, salt=0.0,
                    icon="bottle", note="Keep it warm, dark and half-full of air."),
    "other": dict(label="Other", category="other", days=14, ph=4.0, salt=2.0,
                  icon="jar", note=""),
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  style TEXT NOT NULL DEFAULT 'other',
  vessel TEXT DEFAULT '',
  start_date TEXT NOT NULL,
  target_days REAL NOT NULL,
  salt_pct REAL,
  temp_f REAL NOT NULL DEFAULT 68,
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  finished_date TEXT,
  rating INTEGER,
  verdict TEXT DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id INTEGER NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  ts TEXT NOT NULL,
  temp_f REAL,
  ph REAL,
  activity INTEGER,
  note TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX IF NOT EXISTS idx_read_batch ON readings(batch_id, ts);
"""


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with closing(db()) as conn:
        conn.executescript(SCHEMA)
        conn.commit()


# ---------------------------------------------------------------- forecast
def forecast(b: dict, readings: list[dict], today: date) -> dict:
    start = date.fromisoformat(b["start_date"])
    end = today
    if b["status"] != "active" and b.get("finished_date"):
        end = date.fromisoformat(b["finished_date"])
    elapsed = max(0, (end - start).days)
    readings = sorted(readings, key=lambda r: r["ts"])

    def temp_for_day(day: date) -> float:
        chosen = None
        for r in readings:
            if r.get("temp_f") is None:
                continue
            rday = date.fromisoformat(r["ts"][:10])
            if rday <= day:
                chosen = r["temp_f"]
            else:
                break
        return b["temp_f"] if chosen is None else chosen

    # walk each day of the batch's life and accumulate rate-weighted days
    kinetic = 0.0
    temps = []
    for i in range(elapsed):
        d = start + timedelta(days=i)
        t = temp_for_day(d)
        temps.append(t)
        kinetic += rate_at(t)

    current_temp = temp_for_day(today - timedelta(days=1)) if elapsed else b["temp_f"]
    for r in readings:
        if r.get("temp_f") is not None:
            current_temp = r["temp_f"]
    rate = rate_at(current_temp)
    target = float(b["target_days"])
    progress = kinetic / target if target else 0.0
    remaining = max(0.0, target - kinetic)
    eta = today + timedelta(days=round(remaining / rate)) if rate > 0 else None
    if b["status"] != "active":
        eta = None

    avg_temp = sum(temps) / len(temps) if temps else b["temp_f"]
    pct = round(min(progress, 1.0) * 100, 1)
    status = b["status"]
    if status == "active":
        if progress >= 1.0:
            phase = "ready"
        elif progress >= 0.75:
            phase = "closing"
        elif progress >= 0.35:
            phase = "working"
        elif progress > 0:
            phase = "starting"
        else:
            phase = "fresh"
    else:
        phase = status

    return dict(
        days_elapsed=elapsed,
        kinetic_days=round(kinetic, 2),
        progress_pct=pct,
        rate=round(rate, 3),
        avg_temp_f=round(avg_temp, 1),
        current_temp_f=round(current_temp, 1),
        remaining_days=round(remaining / rate, 1) if rate else None,
        eta=eta.isoformat() if eta else None,
        phase=phase,
        ahead_behind_days=round(elapsed - (kinetic / rate if rate else elapsed), 1),
    )


def hydrate(b: sqlite3.Row | dict, readings: list[dict], today: date) -> dict:
    d = dict(b)
    style = STYLES.get(d["style"], STYLES["other"])
    d["style_meta"] = style
    d["forecast"] = forecast(d, readings, today)
    d["readings"] = readings
    if d.get("ph_ready"):
        pass
    last_ph = next((r["ph"] for r in reversed(readings) if r.get("ph") is not None), None)
    d["last_ph"] = last_ph
    d["ph_target"] = style["ph"] or None
    if last_ph is not None and style["ph"]:
        d["ph_ok"] = last_ph <= style["ph"]
    else:
        d["ph_ok"] = None
    d["salinity_ok"] = None
    if d.get("salt_pct") is not None and style["salt"]:
        d["salinity_ok"] = abs(d["salt_pct"] - style["salt"]) <= max(0.6, style["salt"] * 0.25)
    return d


# ---------------------------------------------------------------- models
class BatchIn(BaseModel):
    name: str
    style: str = "other"
    vessel: str = ""
    start_date: str | None = None
    target_days: float | None = None
    salt_pct: float | None = None
    temp_f: float = 68
    notes: str = ""
    status: str = "active"


class BatchPatch(BaseModel):
    name: str | None = None
    style: str | None = None
    vessel: str | None = None
    start_date: str | None = None
    target_days: float | None = None
    salt_pct: float | None = None
    temp_f: float | None = None
    notes: str | None = None
    status: str | None = None
    finished_date: str | None = None
    rating: int | None = None
    verdict: str | None = None


class ReadingIn(BaseModel):
    ts: str | None = None
    temp_f: float | None = None
    ph: float | None = None
    activity: int | None = None
    note: str = ""


app = FastAPI(title="Cellar", docs_url="/api/docs", redoc_url=None)


@app.middleware("http")
async def no_store_static(request: Request, call_next):
    resp = await call_next(request)
    p = request.url.path
    if p.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache, must-revalidate"
    elif p.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


@app.on_event("startup")
def _startup() -> None:
    init_db()


# ---------------------------------------------------------------- API
@app.get("/api/styles")
def get_styles():
    return STYLES


@app.get("/api/batches")
def list_batches(include_done: int = 1):
    today = date.today()
    out = []
    with closing(db()) as conn:
        rows = conn.execute(
            "SELECT * FROM batches ORDER BY status='active' DESC, start_date DESC"
        ).fetchall()
        for b in rows:
            if not include_done and b["status"] != "active":
                continue
            reads = [dict(r) for r in conn.execute(
                "SELECT * FROM readings WHERE batch_id=? ORDER BY ts", (b["id"],)).fetchall()]
            out.append(hydrate(b, reads, today))
    return out


@app.get("/api/batch/{bid}")
def get_batch(bid: int):
    today = date.today()
    with closing(db()) as conn:
        b = conn.execute("SELECT * FROM batches WHERE id=?", (bid,)).fetchone()
        if not b:
            raise HTTPException(404, "no such batch")
        reads = [dict(r) for r in conn.execute(
            "SELECT * FROM readings WHERE batch_id=? ORDER BY ts", (bid,)).fetchall()]
    return hydrate(b, reads, today)


@app.post("/api/batches")
def create_batch(inp: BatchIn):
    style = STYLES.get(inp.style, STYLES["other"])
    start = inp.start_date or date.today().isoformat()
    days = inp.target_days if inp.target_days is not None else style["days"]
    salt = inp.salt_pct if inp.salt_pct is not None else style["salt"]
    with closing(db()) as conn:
        cur = conn.execute(
            "INSERT INTO batches(name,style,vessel,start_date,target_days,salt_pct,temp_f,notes,status,created_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?)",
            (inp.name.strip(), inp.style, inp.vessel, start, days, salt,
             inp.temp_f, inp.notes, inp.status, datetime.now().isoformat(timespec="seconds")))
        conn.commit()
        bid = cur.lastrowid
    return get_batch(bid)


@app.patch("/api/batch/{bid}")
def patch_batch(bid: int, inp: BatchPatch):
    fields = {k: v for k, v in inp.model_dump().items() if v is not None}
    if not fields:
        raise HTTPException(400, "nothing to update")
    sets = ", ".join(f"{k}=?" for k in fields)
    with closing(db()) as conn:
        conn.execute(f"UPDATE batches SET {sets} WHERE id=?", (*fields.values(), bid))
        conn.commit()
    return get_batch(bid)


@app.delete("/api/batch/{bid}")
def delete_batch(bid: int):
    with closing(db()) as conn:
        conn.execute("DELETE FROM batches WHERE id=?", (bid,))
        conn.commit()
    return {"deleted": bid}


@app.post("/api/batch/{bid}/readings")
def add_reading(bid: int, inp: ReadingIn):
    ts = inp.ts or datetime.now().isoformat(timespec="minutes")
    with closing(db()) as conn:
        b = conn.execute("SELECT id FROM batches WHERE id=?", (bid,)).fetchone()
        if not b:
            raise HTTPException(404, "no such batch")
        conn.execute(
            "INSERT INTO readings(batch_id,ts,temp_f,ph,activity,note) VALUES(?,?,?,?,?,?)",
            (bid, ts, inp.temp_f, inp.ph, inp.activity, inp.note))
        conn.commit()
    return get_batch(bid)


@app.delete("/api/reading/{rid}")
def delete_reading(rid: int):
    with closing(db()) as conn:
        conn.execute("DELETE FROM readings WHERE id=?", (rid,))
        conn.commit()
    return {"deleted": rid}


@app.get("/api/stats")
def stats():
    today = date.today()
    with closing(db()) as conn:
        rows = [dict(r) for r in conn.execute("SELECT * FROM batches").fetchall()]
        nread = conn.execute("SELECT COUNT(*) c FROM readings").fetchone()["c"]
    by_style: dict[str, dict] = {}
    active = ready = 0
    done_days: list[float] = []
    for b in rows:
        reads = []
        st = by_style.setdefault(b["style"], {"total": 0, "done": 0, "good": 0, "days": []})
        st["total"] += 1
        if b["status"] == "active":
            active += 1
        if b["status"] in ("done", "failed"):
            st["done"] += 1
            if b["status"] == "done":
                st["good"] += 1
            if b["finished_date"]:
                dd = (date.fromisoformat(b["finished_date"]) - date.fromisoformat(b["start_date"])).days
                st["days"].append(dd)
                done_days.append(dd)
        if b["status"] == "active":
            with closing(db()) as c2:
                reads = [dict(r) for r in c2.execute(
                    "SELECT * FROM readings WHERE batch_id=?", (b["id"],)).fetchall()]
            if forecast(b, reads, today)["phase"] == "ready":
                ready += 1
    out = []
    for k, v in by_style.items():
        out.append(dict(style=k, label=STYLES.get(k, STYLES["other"])["label"],
                        total=v["total"], done=v["done"], good=v["good"],
                        avg_days=round(sum(v["days"]) / len(v["days"]), 1) if v["days"] else None))
    out.sort(key=lambda x: -x["total"])
    return dict(total=len(rows), active=active, ready=ready, readings=nread,
                avg_finish_days=round(sum(done_days) / len(done_days), 1) if done_days else None,
                by_style=out)


@app.get("/api/export")
def export_all():
    with closing(db()) as conn:
        return dict(
            version=1,
            exported_at=datetime.now().isoformat(timespec="seconds"),
            batches=[dict(r) for r in conn.execute("SELECT * FROM batches").fetchall()],
            readings=[dict(r) for r in conn.execute("SELECT * FROM readings").fetchall()],
        )


@app.post("/api/import")
async def import_all(request: Request):
    payload = await request.json()
    batches = payload.get("batches") or []
    readings = payload.get("readings") or []
    idmap: dict[int, int] = {}
    with closing(db()) as conn:
        for b in batches:
            cur = conn.execute(
                "INSERT INTO batches(name,style,vessel,start_date,target_days,salt_pct,temp_f,notes,"
                "status,finished_date,rating,verdict,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (b.get("name", "imported"), b.get("style", "other"), b.get("vessel", ""),
                 b.get("start_date", date.today().isoformat()), b.get("target_days", 14),
                 b.get("salt_pct"), b.get("temp_f", 68), b.get("notes", ""),
                 b.get("status", "active"), b.get("finished_date"), b.get("rating"),
                 b.get("verdict", ""), 0, b.get("created_at", datetime.now().isoformat(timespec="seconds"))))
            idmap[b.get("id")] = cur.lastrowid
        for r in readings:
            nid = idmap.get(r.get("batch_id"))
            if not nid:
                continue
            conn.execute("INSERT INTO readings(batch_id,ts,temp_f,ph,activity,note) VALUES(?,?,?,?,?,?)",
                         (nid, r.get("ts", datetime.now().isoformat(timespec="minutes")),
                          r.get("temp_f"), r.get("ph"), r.get("activity"), r.get("note", "")))
        conn.commit()
    return {"imported_batches": len(idmap), "imported_readings": len(readings)}


@app.post("/api/demo/seed")
def seed_demo():
    today = date.today()

    def iso(delta):
        return (today - timedelta(days=delta)).isoformat()

    demo = [
        dict(name="Kraut batch 12 — caraway", style="sauerkraut", vessel="3L crock",
             start_date=iso(14), target_days=21, salt_pct=2.0, temp_f=67,
             notes="Green cabbage, 2% salt, 1 tsp caraway. Weighted with a zip bag of brine."),
        dict(name="Gochugaru kimchi", style="kimchi", vessel="Half-gallon jar",
             start_date=iso(2), target_days=5, salt_pct=3.0, temp_f=71,
             notes="Napa brined 2h, paste with pear + fish sauce. Left out to get going."),
        dict(name="Reaper + garlic mash", style="hot-sauce", vessel="Quart jar",
             start_date=iso(26), target_days=30, salt_pct=3.0, temp_f=73,
             notes="3% brine, 6 reapers, half a head of garlic. Blending at day 30."),
        dict(name="Cheddar curds — first press", style="cheese", vessel="Cheese cave / box",
             start_date=iso(9), target_days=30, salt_pct=2.0, temp_f=54,
             notes="2 gal whole milk, mesophilic. Brined 12h, now aging at 54F."),
        dict(name="Dill pickles — kirby", style="pickles", vessel="Half-gallon jar",
             start_date=iso(40), target_days=10, salt_pct=3.5, temp_f=68,
             notes="", status="done", finished_date=iso(31), rating=5,
             verdict="Crunchiest batch yet. Grape leaf did the work."),
        dict(name="Beet kvass", style="kvass", vessel="Quart jar",
             start_date=iso(21), target_days=4, salt_pct=1.0, temp_f=74,
             notes="", status="done", finished_date=iso(16), rating=4,
             verdict="Good, but two days would have been enough in July heat."),
        dict(name="Brett's first garum try", style="garum", vessel="2L jar",
             start_date=iso(35), target_days=180, salt_pct=20.0, temp_f=80,
             notes="Anchovy + salt, 20%. Stirring daily, smells like it should."),
    ]
    reading_plan = {
        "Kraut batch 12 — caraway": [(13, 66, None, 1, "Bubbles starting."), (9, 68, 5.4, 3, "Pushing up the weight."),
                                     (4, 69, 4.4, 4, "Sour, still a little cabbage-y."), (1, 68, 3.9, 4, "")],
        "Gochugaru kimchi": [(2, 71, None, 1, "Packed."), (0, 71, 4.9, 3, "Ripe enough to move to the fridge?")],
        "Reaper + garlic mash": [(24, 72, None, 2, ""), (18, 74, 4.3, 4, "Vigorous."), (10, 73, 3.9, 3, ""),
                                 (3, 74, 3.6, 2, "Tastes ready — blend soon.")],
        "Cheddar curds — first press": [(8, 55, None, 0, "Rind forming."), (4, 54, 5.3, 0, "Small blue spot, wiped.")],
        "Brett's first garum": [(30, 79, None, 1, ""), (20, 81, 5.6, 1, ""), (6, 80, 5.4, 1, "")],
    }
    with closing(db()) as conn:
        for b in demo:
            cur = conn.execute(
                "INSERT INTO batches(name,style,vessel,start_date,target_days,salt_pct,temp_f,notes,status,"
                "finished_date,rating,verdict,is_demo,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,?)",
                (b["name"], b["style"], b["vessel"], b["start_date"], b["target_days"], b["salt_pct"],
                 b["temp_f"], b["notes"], b.get("status", "active"), b.get("finished_date"),
                 b.get("rating"), b.get("verdict", ""), datetime.now().isoformat(timespec="seconds")))
            bid = cur.lastrowid
            for d_ago, tf, ph, act, note in reading_plan.get(b["name"], []):
                conn.execute("INSERT INTO readings(batch_id,ts,temp_f,ph,activity,note) VALUES(?,?,?,?,?,?)",
                             (bid, f"{iso(d_ago)}T09:00", tf, ph, act, note))
        conn.commit()
    return {"seeded": len(demo)}


@app.post("/api/demo/clear")
def clear_demo():
    with closing(db()) as conn:
        cur = conn.execute("DELETE FROM batches WHERE is_demo=1")
        n = cur.rowcount
        conn.commit()
    return {"cleared": n}


@app.get("/api/health")
def health():
    with closing(db()) as conn:
        n = conn.execute("SELECT COUNT(*) c FROM batches").fetchone()["c"]
    return {"ok": True, "batches": n}


@app.get("/")
def index():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    v = str(int(max((STATIC / f).stat().st_mtime for f in ("index.html", "style.css", "app.js"))))
    return HTMLResponse(html.replace("__V__", v), headers={"Cache-Control": "no-store"})


app.mount("/static", StaticFiles(directory=str(STATIC)), name="static")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 4010)))
