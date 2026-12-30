"""Tests for the deploy tool's settings: passwords stay out of the synced file. Needs the packages of
deploy/requirements.txt (skipped without them, as on GitHub)."""

from __future__ import annotations

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

READY = all(importlib.util.find_spec(m) for m in ("keyring", "paramiko", "tkinter"))
if READY:
    import deploy_hockey as dh


@unittest.skipUnless(READY, "keyring, paramiko or tkinter is not installed")
class PasswordsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.file = Path(folder.name) / "deploy_config.json"
        self.vault = {}
        self.broken = False

        def put(_service, name, value):
            if self.broken:
                raise dh.keyring.errors.PasswordSetError("locked")
            self.vault[name] = value

        for target, new in (
            (dh.keyring, {"set_password": put, "get_password": lambda _s, n: self.vault.get(n), "delete_password": lambda _s, n: self.vault.pop(n)}),
            (dh, {"CONFIG_FILE": self.file}),
        ):
            patch = mock.patch.multiple(target, **new)
            patch.start()
            self.addCleanup(patch.stop)

    OLD = {"host": "pi", "password": "s3cret", "neighbor_units": ["x"], "targets": {"live": {"app_port": "1", "admin_password": "léve"}, "test": {"admin_password": ""}}}

    def test_old_passwords_move_out_of_the_file(self):
        self.file.write_text(json.dumps(self.OLD), encoding="utf-8")
        cfg = dh.load_config()
        self.assertEqual((cfg["password"], cfg["targets"]["live"]["admin_password"], cfg["targets"]["test"]["admin_password"]), ("s3cret", "léve", ""))
        left = json.loads(self.file.read_text(encoding="utf-8"))
        self.assertEqual(left, {"host": "pi", "neighbor_units": ["x"], "targets": {"live": {"app_port": "1"}, "test": {}}})
        self.assertEqual(dh.load_config(), cfg)

    def test_nothing_is_lost_when_the_store_fails(self):
        self.file.write_text(json.dumps(self.OLD), encoding="utf-8")
        self.broken = True
        self.assertEqual(dh.load_config()["password"], "s3cret")
        self.assertEqual(json.loads(self.file.read_text(encoding="utf-8"))["password"], "s3cret")

    def test_save_never_writes_a_password(self):
        dh.save_config(self.OLD)
        self.assertNotIn("password", self.file.read_text(encoding="utf-8"))
        self.assertEqual(self.vault, {"ssh": "s3cret", "admin-live": "léve"})
        dh.save_config({"password": ""})
        self.assertNotIn("ssh", self.vault)

    def test_unknown_computer_is_refused(self):
        key = dh.paramiko.ECDSAKey.generate()
        with self.assertRaises(dh.paramiko.SSHException):
            dh.AskHostKey(None).missing_host_key(mock.Mock(), "pi", key)
        with self.assertRaises(dh.paramiko.SSHException):
            dh.AskHostKey(lambda *_: False).missing_host_key(mock.Mock(), "pi", key)


if __name__ == "__main__":
    unittest.main()
