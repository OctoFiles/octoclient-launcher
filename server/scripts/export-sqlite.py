#!/usr/bin/env python3
"""Converts an OctoClient ``loadouts.db`` into SQL for Cloudflare D1.

Usage:
    py server/scripts/export-sqlite.py loadouts.db > migration.sql
    npx wrangler d1 execute octoclient --remote --file migration.sql

The old database may predate message editing and media, so missing columns get
their defaults. Inline base64 images stay in the message body; the new server
only moves *new* uploads into Durable Object storage.
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

# Target columns per table, in schema order. Anything the old file lacks is
# filled with a default so the resulting INSERT always matches the D1 schema.
TABLES: dict[str, tuple[list[str], dict[str, object]]] = {
    "players": (
        ["uuid", "name", "lname", "secret", "created", "seen", "presence", "detail"],
        {"seen": 0, "presence": "online", "detail": ""},
    ),
    "friends": (["owner", "other", "state", "since"], {}),
    "messages": (
        ["id", "sender", "recipient", "body", "media", "sent", "read", "edited", "kind"],
        {"media": None, "read": 0, "edited": 0, "kind": "text"},
    ),
    "typing": (["owner", "other", "at"], {}),
    "groups": (["id", "name", "owner", "created"], {}),
    "group_members": (["group_id", "uuid", "joined"], {}),
    "group_messages": (
        ["id", "group_id", "sender", "body", "media", "sent", "edited", "kind"],
        {"media": None, "edited": 0, "kind": "text"},
    ),
    "group_read": (["group_id", "uuid", "last_id"], {"last_id": 0}),
    "group_typing": (["group_id", "uuid", "at"], {}),
    "loadouts": (["uuid", "name", "loadout", "updated"], {}),
    "skins": (["uuid", "skin", "model", "updated"], {}),
    "launcher_loadouts": (["uuid", "modules", "selection", "updated"], {}),
}


def literal(value: object) -> str:
    if value is None:
        return "NULL"
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, bytes):
        return "NULL"
    text = str(value)
    return "'" + text.replace("'", "''") + "'"


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    source = Path(sys.argv[1])
    if not source.exists():
        print(f"Datei nicht gefunden: {source}", file=sys.stderr)
        return 1

    connection = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    out = sys.stdout
    out.write("-- OctoClient migration\n")

    for table, (wanted, defaults) in TABLES.items():
        try:
            existing = {
                row["name"]
                for row in connection.execute(f"PRAGMA table_info({table})")
            }
        except sqlite3.Error:
            existing = set()
        if not existing:
            print(f"{table}: nicht vorhanden, übersprungen", file=sys.stderr)
            continue

        columns = [column for column in wanted if column in existing or column in defaults]
        if not columns:
            continue
        select = ", ".join(
            column if column in existing else f"NULL AS {column}" for column in columns
        )
        rows = connection.execute(f"SELECT {select} FROM {table}").fetchall()

        for row in rows:
            values = []
            for column in columns:
                value = row[column]
                if value is None and column in defaults:
                    value = defaults[column]
                values.append(literal(value))
            # The player row keeps whatever identity the launcher already claimed:
            # running the migration before *or* after the first start of 0.4.0 must
            # both leave a usable secret, otherwise the client would start over and
            # wipe the migrated chats through its reclaim fallback.
            verb = "INSERT OR IGNORE" if table == "players" else "INSERT OR REPLACE"
            out.write(
                f"{verb} INTO {table} ({', '.join(columns)}) "
                f"VALUES ({', '.join(values)});\n"
            )
        print(f"{table}: {len(rows)} Zeilen", file=sys.stderr)

    connection.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
