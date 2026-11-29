#!/usr/bin/env python3
"""lunchfinder – Essensplaner mit live synchronisierter Einkaufsliste.

Start:      python server.py          (LF_HOST, LF_PORT, LF_DATA per Umgebung)
Nutzer:     python admin.py add <name>
Erreichbar: nur HTTP; HTTPS + Pfad /lunchfinder übernimmt der Reverse Proxy.
Alle Pfade im Frontend sind relativ, daher ist das Präfix egal.
"""
import hashlib
import json
import os
import re
import secrets
import threading
import time
from datetime import date, timedelta

from flask import Flask, Response, g, jsonify, request
from flask_sock import Sock
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

import common

HOST = os.environ.get("LF_HOST", "0.0.0.0")
PORT = int(os.environ.get("LF_PORT", "8095"))
MAX_WEEKS = 3            # aktuelle Woche + 2 Folgewochen
COOKIE = "lf_session"
REMEMBER_DAYS = 90
SHORT_HOURS = 24

app = Flask(__name__, static_folder="static", static_url_path="/static")
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
sock = Sock(app)
common.init_db()


# ---------------------------------------------------------------- Helfer
def db():
    if "db" not in g:
        g.db = common.connect()
    return g.db


@app.teardown_appcontext
def _close(_exc):
    d = g.pop("db", None)
    if d:
        d.close()


def err(msg, code=400):
    return jsonify(error=msg), code


def now():
    return int(time.time())


def token_hash(t):
    return hashlib.sha256(t.encode()).hexdigest()


def auth_user():
    tok = request.cookies.get(COOKIE)
    if not tok:
        return None
    return db().execute(
        "SELECT u.id, u.username, u.must_change FROM sessions s JOIN users u ON u.id=s.user_id "
        "WHERE s.token_hash=? AND s.expires>?", (token_hash(tok), now())).fetchone()


def user_json(u):
    return {"id": u["id"], "username": u["username"], "must_change": bool(u["must_change"])}


@app.before_request
def guard():
    if not request.path.startswith("/api/"):
        return None
    if request.method not in ("GET", "HEAD") and not request.is_json:
        return err("JSON erwartet.", 415)      # schützt zusätzlich vor Cross-Site-Formularen
    if request.endpoint in ("login", "logout"):
        return None
    u = auth_user()
    if not u:
        return err("Nicht angemeldet.", 401)
    g.user = u
    return None


@app.after_request
def no_store(resp):
    if request.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    elif request.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"      # immer per ETag prüfen
    return resp


# ---------------------------------------------------------------- Live-Push
class Client:
    def __init__(self, ws):
        self.ws, self.lock = ws, threading.Lock()

    def send(self, msg):
        with self.lock:
            self.ws.send(msg)


clients, clients_lock = set(), threading.Lock()


def notify(*kinds):
    by = g.user["id"]
    with clients_lock:
        targets = list(clients)
    dead = []
    for c in targets:
        try:
            for k in kinds:
                c.send(json.dumps({"type": k, "by": by}))
        except Exception:
            dead.append(c)
    if dead:
        with clients_lock:
            clients.difference_update(dead)


@sock.route("/ws")
def ws_handler(ws):
    ok = auth_user() is not None
    d = g.pop("db", None)
    if d:
        d.close()
    if not ok:
        ws.close()
        return
    c = Client(ws)
    with clients_lock:
        clients.add(c)
    last = time.time()
    try:
        while time.time() - last < 90:       # Client pingt alle 25 s
            m = ws.receive(timeout=30)
            if m is not None:
                last = time.time()
                if m == "ping":
                    c.send("pong")
    except Exception:
        pass
    finally:
        with clients_lock:
            clients.discard(c)


# ---------------------------------------------------------------- Login
_fails, _fails_lock = {}, threading.Lock()


def throttled(ip):
    cut = time.time() - 300
    with _fails_lock:
        _fails[ip] = [t for t in _fails.get(ip, []) if t > cut]
        return len(_fails[ip]) >= 8


def register_fail(ip):
    with _fails_lock:
        _fails.setdefault(ip, []).append(time.time())


def cookie_path(j):
    """Der Browser kennt den Proxy-Pfad (z. B. /lunchfinder/) und schickt ihn mit."""
    p = str(j.get("base") or "/")
    if not re.fullmatch(r"/[A-Za-z0-9_\-./]*", p):
        return "/"
    return p.rstrip("/") or "/"


@app.post("/api/login")
def login():
    j = request.get_json(silent=True) or {}
    ip = request.remote_addr or "?"
    if throttled(ip):
        return err("Zu viele Fehlversuche. Bitte in ein paar Minuten erneut versuchen.", 429)
    u = db().execute("SELECT * FROM users WHERE username=?", (str(j.get("username", "")).strip(),)).fetchone()
    if not u or not check_password_hash(u["pw_hash"], str(j.get("password", ""))):
        register_fail(ip)
        return err("Benutzername oder Passwort ist falsch.", 401)
    remember = bool(j.get("remember"))
    token = secrets.token_urlsafe(32)
    ttl = REMEMBER_DAYS * 86400 if remember else SHORT_HOURS * 3600
    db().execute("DELETE FROM sessions WHERE expires<?", (now(),))
    db().execute("INSERT INTO sessions(token_hash,user_id,expires) VALUES(?,?,?)", (token_hash(token), u["id"], now() + ttl))
    db().commit()
    resp = jsonify(user=user_json(u))
    resp.set_cookie(COOKIE, token, max_age=ttl if remember else None, httponly=True,
                    samesite="Lax", secure=request.is_secure, path=cookie_path(j))
    return resp


@app.post("/api/logout")
def logout():
    j = request.get_json(silent=True) or {}
    tok = request.cookies.get(COOKIE)
    if tok:
        db().execute("DELETE FROM sessions WHERE token_hash=?", (token_hash(tok),))
        db().commit()
    resp = jsonify(ok=True)
    resp.delete_cookie(COOKIE, path=cookie_path(j))
    return resp


@app.get("/api/me")
def me():
    return jsonify(user=user_json(g.user))


@app.post("/api/password")
def password():
    j = request.get_json(silent=True) or {}
    old, new = str(j.get("old", "")), str(j.get("new", ""))
    row = db().execute("SELECT pw_hash FROM users WHERE id=?", (g.user["id"],)).fetchone()
    if not check_password_hash(row["pw_hash"], old):
        return err("Das aktuelle Passwort ist falsch.", 403)
    if len(new) < 8:
        return err("Das neue Passwort braucht mindestens 8 Zeichen.")
    if new == old:
        return err("Das neue Passwort muss sich vom alten unterscheiden.")
    db().execute("UPDATE users SET pw_hash=?, must_change=0 WHERE id=?", (generate_password_hash(new), g.user["id"]))
    db().execute("DELETE FROM sessions WHERE user_id=? AND token_hash!=?",
                 (g.user["id"], token_hash(request.cookies.get(COOKIE, ""))))
    db().commit()
    return jsonify(ok=True)


@app.get("/api/users")
def users():
    rows = db().execute("SELECT id, username FROM users ORDER BY username").fetchall()
    return jsonify(users=[{"id": r["id"], "username": r["username"]} for r in rows])


# ---------------------------------------------------------------- Essensplan
def window():
    t = date.today()
    start = t - timedelta(days=t.weekday())
    return t, start, start + timedelta(days=7 * MAX_WEEKS - 1)


def parse_day(s):
    try:
        d = date.fromisoformat(s)
    except (TypeError, ValueError):
        return None
    _, a, b = window()
    return d if a <= d <= b else None


@app.get("/api/plan")
def plan_get():
    t, a, b = window()
    rng = (a.isoformat(), b.isoformat())
    days = {}
    for r in db().execute("SELECT day, meal_id, custom FROM plan WHERE day BETWEEN ? AND ?", rng):
        days[r["day"]] = {"meal_id": r["meal_id"], "custom": r["custom"], "att": {}}
    for r in db().execute("SELECT day, user_id, status FROM attendance WHERE day BETWEEN ? AND ?", rng):
        days.setdefault(r["day"], {"meal_id": None, "custom": "", "att": {}})["att"][str(r["user_id"])] = r["status"]
    return jsonify(today=t.isoformat(), start=a.isoformat(), weeks=MAX_WEEKS, days=days)


@app.put("/api/plan/<day>")
def plan_put(day):
    d = parse_day(day)
    if not d:
        return err("Dieses Datum liegt außerhalb des Planungszeitraums.")
    j = request.get_json(silent=True) or {}
    meal_id = j.get("meal_id")
    custom = str(j.get("custom") or "").strip()[:120]
    if meal_id is not None:
        if not isinstance(meal_id, int) or not db().execute("SELECT 1 FROM meals WHERE id=?", (meal_id,)).fetchone():
            return err("Gericht nicht gefunden.", 404)
        custom = ""
    if meal_id is None and not custom:
        db().execute("DELETE FROM plan WHERE day=?", (d.isoformat(),))
    else:
        db().execute("INSERT INTO plan(day,meal_id,custom) VALUES(?,?,?) "
                     "ON CONFLICT(day) DO UPDATE SET meal_id=excluded.meal_id, custom=excluded.custom",
                     (d.isoformat(), meal_id, custom))
    db().commit()
    notify("plan")
    return jsonify(ok=True)


@app.put("/api/plan/<day>/attendance")
def attendance_put(day):
    d = parse_day(day)
    if not d:
        return err("Dieses Datum liegt außerhalb des Planungszeitraums.")
    j = request.get_json(silent=True) or {}
    uid, status = j.get("user_id"), j.get("status")
    if status not in (None, "in", "out"):
        return err("Ungültiger Status.")
    if not isinstance(uid, int) or not db().execute("SELECT 1 FROM users WHERE id=?", (uid,)).fetchone():
        return err("Nutzer nicht gefunden.", 404)
    if status is None:
        db().execute("DELETE FROM attendance WHERE day=? AND user_id=?", (d.isoformat(), uid))
    else:
        db().execute("INSERT INTO attendance(day,user_id,status) VALUES(?,?,?) "
                     "ON CONFLICT(day,user_id) DO UPDATE SET status=excluded.status", (d.isoformat(), uid, status))
    db().commit()
    notify("plan")
    return jsonify(ok=True)


# ---------------------------------------------------------------- Gerichte
def meal_json(r):
    return {"id": r["id"], "name": r["name"], "recipe": r["recipe"], "ingredients": json.loads(r["ingredients"])}


def clean_meal(j):
    name = str(j.get("name") or "").strip()[:100]
    if not name:
        return None
    raw = j.get("ingredients")
    raw = raw if isinstance(raw, list) else []
    ings = [" ".join(str(x).split())[:100] for x in raw if str(x).strip()][:80]
    return name, str(j.get("recipe") or "").strip()[:10000], json.dumps(ings, ensure_ascii=False)


@app.get("/api/meals")
def meals_get():
    rows = db().execute("SELECT * FROM meals ORDER BY name COLLATE NOCASE").fetchall()
    return jsonify(meals=[meal_json(r) for r in rows])


@app.post("/api/meals")
def meals_add():
    m = clean_meal(request.get_json(silent=True) or {})
    if not m:
        return err("Bitte einen Namen angeben.")
    cur = db().execute("INSERT INTO meals(name,recipe,ingredients) VALUES(?,?,?)", m)
    db().commit()
    notify("meals")
    return jsonify(id=cur.lastrowid)


@app.put("/api/meals/<int:mid>")
def meals_put(mid):
    m = clean_meal(request.get_json(silent=True) or {})
    if not m:
        return err("Bitte einen Namen angeben.")
    cur = db().execute("UPDATE meals SET name=?, recipe=?, ingredients=? WHERE id=?", (*m, mid))
    db().commit()
    if not cur.rowcount:
        return err("Gericht nicht gefunden.", 404)
    notify("meals")
    return jsonify(ok=True)


@app.delete("/api/meals/<int:mid>")
def meals_del(mid):
    db().execute("DELETE FROM meals WHERE id=?", (mid,))
    db().execute("DELETE FROM plan WHERE meal_id IS NULL AND custom=''")
    db().commit()
    notify("meals", "plan")
    return jsonify(ok=True)


# ---------------------------------------------------------------- Einkaufsliste
def resolve_store(v):
    """None = ohne Markt, int = gültiger Markt, False = ungültig."""
    if v in (None, ""):
        return None
    if not isinstance(v, int) or not db().execute("SELECT 1 FROM stores WHERE id=?", (v,)).fetchone():
        return False
    return v


def clean_text(t, n=200):
    return " ".join(str(t or "").split())[:n]


@app.get("/api/shop")
def shop_get():
    stores = db().execute("SELECT id, name FROM stores ORDER BY sort, id").fetchall()
    items = db().execute(
        "SELECT i.id, i.text, i.store_id, i.checked, i.created, u.username AS who "
        "FROM items i LEFT JOIN users u ON u.id=i.checked_by").fetchall()
    return jsonify(
        stores=[{"id": s["id"], "name": s["name"]} for s in stores],
        items=[{"id": i["id"], "text": i["text"], "store_id": i["store_id"], "checked": bool(i["checked"]),
                "by": i["who"], "created": i["created"]} for i in items])


@app.post("/api/shop/stores")
def store_add():
    name = clean_text((request.get_json(silent=True) or {}).get("name"), 60)
    if not name:
        return err("Bitte einen Namen angeben.")
    nxt = db().execute("SELECT COALESCE(MAX(sort),0)+1 FROM stores").fetchone()[0]
    db().execute("INSERT INTO stores(name,sort) VALUES(?,?)", (name, nxt))
    db().commit()
    notify("shop")
    return jsonify(ok=True)


@app.put("/api/shop/stores/<int:sid>")
def store_put(sid):
    name = clean_text((request.get_json(silent=True) or {}).get("name"), 60)
    if not name:
        return err("Bitte einen Namen angeben.")
    db().execute("UPDATE stores SET name=? WHERE id=?", (name, sid))
    db().commit()
    notify("shop")
    return jsonify(ok=True)


@app.delete("/api/shop/stores/<int:sid>")
def store_del(sid):
    db().execute("DELETE FROM stores WHERE id=?", (sid,))     # Artikel wandern zu „Ohne Markt“
    db().commit()
    notify("shop")
    return jsonify(ok=True)


@app.post("/api/shop/stores/<int:sid>/move")
def store_move(sid):
    d = -1 if (request.get_json(silent=True) or {}).get("dir", 0) < 0 else 1
    ids = [r["id"] for r in db().execute("SELECT id FROM stores ORDER BY sort, id")]
    if sid in ids:
        i = ids.index(sid)
        j = i + d
        if 0 <= j < len(ids):
            ids[i], ids[j] = ids[j], ids[i]
        for n, x in enumerate(ids):
            db().execute("UPDATE stores SET sort=? WHERE id=?", (n, x))
        db().commit()
        notify("shop")
    return jsonify(ok=True)


@app.post("/api/shop/items")
def item_add():
    j = request.get_json(silent=True) or {}
    texts = j["items"] if isinstance(j.get("items"), list) else [j.get("text")]
    store_id = resolve_store(j.get("store_id"))
    if store_id is False:
        return err("Markt nicht gefunden.", 404)
    added = 0
    for t in texts:
        t = clean_text(t)
        if not t:
            continue
        dup = db().execute("SELECT 1 FROM items WHERE checked=0 AND lower(text)=lower(?) AND store_id IS ?",
                           (t, store_id)).fetchone()
        if dup:
            continue
        db().execute("INSERT INTO items(text,store_id,created) VALUES(?,?,?)", (t, store_id, now()))
        added += 1
    db().commit()
    if added:
        notify("shop")
    return jsonify(added=added)


@app.put("/api/shop/items/<int:iid>")
def item_put(iid):
    r = db().execute("SELECT * FROM items WHERE id=?", (iid,)).fetchone()
    if not r:
        return err("Artikel nicht gefunden.", 404)
    j = request.get_json(silent=True) or {}
    text, store_id, checked, by = r["text"], r["store_id"], r["checked"], r["checked_by"]
    if "text" in j:
        text = clean_text(j["text"])
        if not text:
            return err("Der Text darf nicht leer sein.")
    if "store_id" in j:
        store_id = resolve_store(j["store_id"])
        if store_id is False:
            return err("Markt nicht gefunden.", 404)
    if "checked" in j:
        c = 1 if j["checked"] else 0
        if c != checked:                      # explizit setzen statt umschalten -> keine Flip-Flops
            checked, by = c, (g.user["id"] if c else None)
    db().execute("UPDATE items SET text=?, store_id=?, checked=?, checked_by=? WHERE id=?",
                 (text, store_id, checked, by, iid))
    db().commit()
    notify("shop")
    return jsonify(ok=True)


@app.delete("/api/shop/items/<int:iid>")
def item_del(iid):
    db().execute("DELETE FROM items WHERE id=?", (iid,))
    db().commit()
    notify("shop")
    return jsonify(ok=True)


@app.delete("/api/shop/checked")
def items_clear():
    db().execute("DELETE FROM items WHERE checked=1")
    db().commit()
    notify("shop")
    return jsonify(ok=True)


# ---------------------------------------------------------------- Frontend
@app.get("/")
def index():
    """index.html mit Versions-Parameter (mtime) an CSS/JS -> Browser/Proxy laden nach Updates neu."""
    html = open(os.path.join(app.static_folder, "index.html"), encoding="utf-8").read()
    for f in ("style.css", "app.js"):
        v = int(os.path.getmtime(os.path.join(app.static_folder, f)))
        html = html.replace(f"static/{f}", f"static/{f}?v={v}")
    resp = Response(html, mimetype="text/html")
    resp.headers["Cache-Control"] = "no-store"
    return resp


if __name__ == "__main__":
    print(f"lunchfinder läuft auf http://{HOST}:{PORT}  (Daten: {common.DATA_DIR})")
    app.run(host=HOST, port=PORT, threaded=True)
