#!/usr/bin/env python3
"""Guarded, one-time import of the browser app's local data into Electron."""
import os
import shutil
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from backup_local import attachments


CORE_TABLES = ("clients", "invoices", "expenses", "documents", "fixed_assets")


def tables(connection):
    return [row[0] for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )]


def row_count(connection, table):
    return connection.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0]


def import_data(source_dir, target_dir):
    source_dir = os.path.abspath(source_dir)
    target_dir = os.path.abspath(target_dir)
    source_db = os.path.join(source_dir, "accounts.sqlite")
    target_db = os.path.join(target_dir, "accounts.sqlite")
    if not os.path.isfile(source_db):
        raise RuntimeError(f"Browser database not found: {source_db}")
    if os.path.realpath(source_dir) == os.path.realpath(target_dir):
        raise RuntimeError("Source and Electron data folders are the same.")
    if not os.path.isfile(target_db):
        raise RuntimeError("Electron database is not initialised yet.")

    target = sqlite3.connect(target_db, timeout=30)
    snapshot = None
    copied_files = []
    committed = False
    try:
        existing = [t for t in tables(target)
                    if t not in ("settings", "audit", "invoice_counters") and row_count(target, t)]
        if existing:
            raise RuntimeError("Electron already has data; refusing to overwrite it (tables: " + ", ".join(existing) + ").")

        temp_dir = tempfile.mkdtemp(prefix="brd-browser-import-")
        snapshot_path = os.path.join(temp_dir, "browser-snapshot.sqlite")
        src = sqlite3.connect(Path(source_db).as_uri() + '?mode=ro', uri=True, timeout=30)
        snapshot = sqlite3.connect(snapshot_path)
        try:
            src.backup(snapshot)
            if not any(row_count(snapshot, t) for t in CORE_TABLES):
                raise RuntimeError("The browser database contains no client, invoice, expense, document or asset records.")
            source_tables = tables(snapshot)
            target_tables = tables(target)
            if not set(source_tables).issubset(target_tables) or not set(CORE_TABLES).issubset(source_tables):
                raise RuntimeError("Browser database is incompatible with this desktop version.")
            for table in source_tables:
                source_columns = [r[1] for r in snapshot.execute(f'PRAGMA table_info("{table}")')]
                target_columns = [r[1] for r in target.execute(f'PRAGMA table_info("{table}")')]
                if not set(source_columns).issubset(target_columns):
                    raise RuntimeError(f"Browser database has unsupported columns in {table}.")
            refs = attachments(snapshot)
            files_dir = os.path.join(target_dir, "files")
            os.makedirs(files_dir, mode=0o700, exist_ok=True)
            for name in dict.fromkeys(ref[4] for ref in refs):
                original = os.path.join(source_dir, "files", name)
                destination = os.path.join(files_dir, name)
                if not os.path.isfile(original) or os.path.islink(original):
                    raise RuntimeError(f"Attachment missing for {name}.")
                if os.path.exists(destination):
                    raise RuntimeError(f"An Electron attachment already uses file {name}.")
                shutil.copy2(original, destination)
                copied_files.append(destination)
        finally:
            src.close()

        backup_path = target_db + ".before-import-" + time.strftime("%Y%m%d-%H%M%S")
        backup = sqlite3.connect(backup_path)
        try:
            target.backup(backup)
        finally:
            backup.close()

        target.execute("PRAGMA foreign_keys=OFF")
        target.execute("ATTACH DATABASE ? AS browser_source", (snapshot_path,))
        target.execute("BEGIN IMMEDIATE")
        for table in source_tables:
            if table != "audit":
                target.execute(f'DELETE FROM "{table}"')
        for table in source_tables:
            columns = [r[1] for r in snapshot.execute(f'PRAGMA table_info("{table}")')]
            quoted = ",".join('"' + c.replace('"', '""') + '"' for c in columns)
            target.execute(f'INSERT INTO main."{table}" ({quoted}) SELECT {quoted} FROM browser_source."{table}"')
        for table, column, record_id, _, name in refs:
            target.execute(f'UPDATE {table} SET {column}=? WHERE id=?', (os.path.join(files_dir, name), record_id))
        violations = target.execute("PRAGMA foreign_key_check").fetchall()
        if violations:
            raise RuntimeError(f"Imported database has {len(violations)} foreign-key violations.")
        integrity = target.execute("PRAGMA integrity_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"Imported database integrity check failed: {integrity}")
        target.commit()
        committed = True
        target.execute("DETACH DATABASE browser_source")
        target.execute("PRAGMA foreign_keys=ON")
        os.chmod(target_db, 0o600)
        print("Imported browser records into Electron: " + ", ".join(
            f"{t}={row_count(target, t)}" for t in CORE_TABLES
        ))
        print(f"Copied {len(refs)} attachments. Recovery copy: {backup_path}")
    except Exception:
        if target.in_transaction:
            target.rollback()
        for item in ([] if committed else copied_files):
            try:
                os.unlink(item)
            except OSError:
                pass
        raise
    finally:
        if snapshot is not None:
            snapshot.close()
        target.close()
        if 'temp_dir' in locals():
            shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: import_browser_data.py SOURCE_DATA_DIR ELECTRON_DATA_DIR")
    import_data(sys.argv[1], sys.argv[2])
