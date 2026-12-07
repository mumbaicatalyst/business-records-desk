import sqlite3
import subprocess
import sys
import tempfile
import unittest
import zipfile
from contextlib import closing
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'


class RestoreTests(unittest.TestCase):
    def test_backup_round_trip_and_missing_attachment(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            source = root / 'source'
            (source / 'files').mkdir(parents=True)
            doc_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
            attachment = source / 'files' / doc_id
            attachment.write_bytes(b'synthetic receipt')
            with closing(sqlite3.connect(source / 'accounts.sqlite')) as conn:
                conn.execute('CREATE TABLE documents(id TEXT PRIMARY KEY, path TEXT)')
                conn.execute('INSERT INTO documents VALUES (?, ?)', (doc_id, str(attachment)))
                conn.commit()

            archive = root / 'backup.zip'
            restored = root / 'restored'
            subprocess.run([sys.executable, SCRIPTS / 'backup_local.py', source, archive], check=True)
            subprocess.run([sys.executable, SCRIPTS / 'restore_local.py', archive, restored], check=True)
            with closing(sqlite3.connect(restored / 'accounts.sqlite')) as conn:
                self.assertEqual(conn.execute('PRAGMA integrity_check').fetchone(), ('ok',))
                self.assertEqual(conn.execute('SELECT id, path FROM documents').fetchall(),
                                 [(doc_id, str(restored / 'files' / doc_id))])
            self.assertEqual((restored / 'files' / doc_id).read_bytes(), b'synthetic receipt')

            incomplete = root / 'incomplete.zip'
            with zipfile.ZipFile(archive) as original, zipfile.ZipFile(incomplete, 'w') as trimmed:
                for name in original.namelist():
                    if name != f'files/{doc_id}':
                        trimmed.writestr(name, original.read(name))
            target = root / 'failed-restore'
            result = subprocess.run([sys.executable, SCRIPTS / 'restore_local.py', incomplete, target],
                                    capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('A referenced file is missing', result.stderr)
            self.assertFalse(target.exists())
