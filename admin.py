#!/usr/bin/env python3
"""Benutzerverwaltung für lunchfinder.

  python admin.py add <name> [-p STARTPASSWORT]
  python admin.py list
  python admin.py passwd <name> [-p NEUES_STARTPASSWORT]
  python admin.py delete <name>

Neue Nutzer und zurückgesetzte Passwörter müssen beim ersten Login geändert werden.
"""
import argparse
import getpass
import secrets
import sqlite3
import sys
import time

from werkzeug.security import generate_password_hash

import common


def ask_password(given):
    pw = given or getpass.getpass("Startpasswort (leer = zufällig erzeugen): ")
    generated = False
    if not pw:
        pw, generated = secrets.token_urlsafe(9), True
    if len(pw) < 8:
        sys.exit("Das Passwort muss mindestens 8 Zeichen haben.")
    return pw, generated


def find(c, name):
    row = c.execute("SELECT * FROM users WHERE username=?", (name,)).fetchone()
    if not row:
        sys.exit(f"Nutzer „{name}“ existiert nicht.")
    return row


def cmd_add(c, a):
    pw, gen = ask_password(a.password)
    try:
        c.execute(
            "INSERT INTO users(username,pw_hash,must_change,created) VALUES(?,?,1,?)",
            (a.name.strip(), generate_password_hash(pw), int(time.time())),
        )
    except sqlite3.IntegrityError:
        sys.exit(f"Nutzer „{a.name}“ existiert bereits.")
    c.commit()
    print(f"Nutzer „{a.name}“ angelegt." + (f" Startpasswort: {pw}" if gen else ""))


def cmd_list(c, a):
    rows = c.execute("SELECT username, must_change, created FROM users ORDER BY username").fetchall()
    if not rows:
        print("Noch keine Nutzer.")
    for r in rows:
        flag = "  (muss Passwort ändern)" if r["must_change"] else ""
        print(f"{r['username']}{flag}")


def cmd_passwd(c, a):
    u = find(c, a.name)
    pw, gen = ask_password(a.password)
    c.execute("UPDATE users SET pw_hash=?, must_change=1 WHERE id=?", (generate_password_hash(pw), u["id"]))
    c.execute("DELETE FROM sessions WHERE user_id=?", (u["id"],))
    c.commit()
    print(f"Passwort für „{a.name}“ gesetzt, alle Sitzungen beendet." + (f" Startpasswort: {pw}" if gen else ""))


def cmd_delete(c, a):
    u = find(c, a.name)
    if input(f"Nutzer „{u['username']}“ wirklich löschen? [j/N] ").strip().lower() != "j":
        return print("Abgebrochen.")
    c.execute("DELETE FROM users WHERE id=?", (u["id"],))
    c.commit()
    print("Gelöscht.")


def main():
    p = argparse.ArgumentParser(description="lunchfinder Benutzerverwaltung")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, fn, pw in (("add", cmd_add, True), ("list", cmd_list, False), ("passwd", cmd_passwd, True), ("delete", cmd_delete, False)):
        sp = sub.add_parser(name)
        if name != "list":
            sp.add_argument("name")
        if pw:
            sp.add_argument("-p", "--password")
        sp.set_defaults(fn=fn)
    a = p.parse_args()
    common.init_db()
    c = common.connect()
    a.fn(c, a)
    c.close()


if __name__ == "__main__":
    main()
