#!/usr/bin/env python3
"""Restore an accounting ZIP to a new, separate data directory."""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path

from backup_local import attachments, checksum, document_hashes


def restore(archive_path, destination):
    destination = Path(destination).absolute()
    if os.path.lexists(destination):
        raise RuntimeError('Choose a new data directory for the restore.')
    with tempfile.TemporaryDirectory(prefix='.mumbai-restore-', dir=destination.parent) as tmp:
        staged = Path(tmp) / 'data'
        staged.mkdir(mode=0o700)
        (staged / 'files').mkdir(mode=0o700)
        with zipfile.ZipFile(archive_path) as archive:
            names = archive.namelist()
            if len(names) != len(set(names)):
                raise RuntimeError('Backup contains duplicate file entries.')
            manifest = json.loads(archive.read('manifest.json'))
            if manifest.get('format') != 'mumbai-accounting-backup' or manifest.get('version') not in (1, 2):
                raise RuntimeError('Unsupported accounting backup.')

            def copy_entry(name):
                with archive.open(name) as source, (staged / name).open('xb') as target:
                    os.fchmod(target.fileno(), 0o600)
                    shutil.copyfileobj(source, target)
                if 'sha256' in manifest and checksum(staged / name) != manifest['sha256'].get(name):
                    raise RuntimeError('Backup checksum mismatch.')

            copy_entry('accounts.sqlite')
            with closing(sqlite3.connect(staged / 'accounts.sqlite')) as conn:
                conn.execute('PRAGMA trusted_schema=OFF')
                if conn.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or conn.execute('PRAGMA foreign_key_check').fetchone():
                    raise RuntimeError('Backup database failed integrity checks.')
                refs = attachments(conn)
                copied = set()
                for table, column, record_id, _, filename in refs:
                    name = 'files/' + filename
                    if name not in names:
                        raise RuntimeError('A referenced file is missing from this backup.')
                    if name not in copied:
                        copy_entry(name)
                        copied.add(name)
                    conn.execute(f'UPDATE {table} SET {column}=? WHERE id=?',
                                 (str(destination / name), record_id))
                if any(checksum(staged / 'files' / doc_id) != digest
                       for doc_id, digest in document_hashes(conn).items()):
                    raise RuntimeError('Evidence verification failed.')
                conn.commit()
        if os.path.lexists(destination):
            raise RuntimeError('The restore directory already exists.')
        staged.rename(destination)


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Usage: restore_local.py BACKUP.zip NEW_DATA_DIRECTORY')
    restore(sys.argv[1], sys.argv[2])
