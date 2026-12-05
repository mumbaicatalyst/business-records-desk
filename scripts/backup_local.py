#!/usr/bin/env python3
"""Create a consistent SQLite-and-documents ZIP from a running local workspace."""
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
import zipfile
from contextlib import closing
from pathlib import Path


def attachments(connection):
    refs = []
    documents = dict(connection.execute('SELECT id, path FROM documents'))
    for doc_id, path in documents.items():
        refs.append(('documents', 'path', doc_id, path, doc_id))
    invoice_columns = {row[1] for row in connection.execute('PRAGMA table_info(invoices)')}
    for column, suffixes in [('issued_pdf_path', ('.issued.pdf', '.template.pdf')),
                             ('issued_json_path', ('.issued.json',))]:
        if column not in invoice_columns:
            continue
        for invoice_id, path in connection.execute(f'SELECT id, {column} FROM invoices WHERE {column} IS NOT NULL'):
            name = Path(path).name
            if name not in [invoice_id + suffix for suffix in suffixes] and not (column == 'issued_pdf_path' and name in documents and documents[name] == path):
                raise RuntimeError('Invalid issued file name in database.')
            refs.append(('invoices', column, invoice_id, path, name))
    for _, _, record_id, _, name in refs:
        if not re.fullmatch(r'[0-9a-f-]+', record_id) or name != Path(name).name:
            raise RuntimeError('Invalid attachment identifier in database.')
    return refs


def main():
    data_dir, output = map(Path, sys.argv[1:3])
    source_path = data_dir / 'accounts.sqlite'
    if not source_path.is_file():
        raise RuntimeError('Local database was not found.')
    with tempfile.TemporaryDirectory(prefix='brd-backup-') as tmp:
        snapshot_path = Path(tmp) / 'accounts.sqlite'
        for attempt in range(3):
            try:
                # SQLite may need to recreate WAL sidecars before it can read a cleanly closed database.
                with closing(sqlite3.connect(source_path.resolve().as_uri() + '?mode=rw', uri=True)) as src, \
                     closing(sqlite3.connect(snapshot_path)) as dst:
                    src.execute('PRAGMA query_only=ON')
                    src.backup(dst)
                    if dst.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
                        raise RuntimeError('The database snapshot failed its integrity check.')
                    refs = attachments(dst)
                break
            except sqlite3.OperationalError as error:
                message = str(error).lower()
                if attempt == 2 or not any(cause in message for cause in ('locked', 'unable to open database')):
                    raise
                time.sleep(0.1 * (attempt + 1))
        manifest = {'format': 'business-records-desk-backup', 'version': 2,
                    'created_utc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
                    'documents': sum(table == 'documents' for table, *_ in refs),
                    'issued_files': sum(table == 'invoices' for table, *_ in refs)}
        output = output.resolve()
        fd, name = tempfile.mkstemp(prefix='.brd-backup-', dir=output.parent)
        os.close(fd)
        staged = Path(name)
        try:
            with zipfile.ZipFile(staged, 'w', compression=zipfile.ZIP_DEFLATED, allowZip64=True) as archive:
                archive.write(snapshot_path, 'accounts.sqlite')
                archive.writestr('manifest.json', json.dumps(manifest, indent=2))
                for filename in dict.fromkeys(ref[4] for ref in refs):
                    source = data_dir / 'files' / filename
                    if not source.is_file() or source.is_symlink():
                        raise RuntimeError('A referenced document or issued copy is missing; backup was not uploaded.')
                    archive.write(source, 'files/' + filename)
            os.replace(staged, output)
        finally:
            staged.unlink(missing_ok=True)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        sys.exit(1)
