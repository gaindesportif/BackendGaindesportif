import argparse
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import deploy
from deploy import Dokploy


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        state = Path(directory.name)
        config = state / "config.json"
        config.write_text(json.dumps({
            "backend": "backend-id", "frontend": "frontend-id",
            "dokploy_url": "http://127.0.0.1:3000", "backup_project": "backups",
        }))
        for name in ("dokploy-token", "migration-url"):
            (state / name).write_text("test")
        self.args = argparse.Namespace(state=state, config=config, check=False, retry_failed=False)
        self.events = []
        env = patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(state)})
        env.start()
        self.addCleanup(env.stop)
        self.api = Mock()
        self.api.call.side_effect = [
            {"appName": name, "autoDeploy": False} for _, name, _ in deploy.APPS.values()
        ]
        self.api.deploy.side_effect = lambda app, *_: self.events.append(app)
        dokploy = patch.object(deploy, "Dokploy", return_value=self.api)
        dokploy.start()
        self.addCleanup(dokploy.stop)

    def release(self, revisions, migration=None, ready=None, ci_passed=True):
        with (
            patch.object(deploy, "main_revision", side_effect=revisions),
            patch.object(deploy, "passed_ci", return_value=ci_passed),
            patch.object(deploy, "migrate", side_effect=migration or (lambda *_: self.events.append("migration"))),
            patch.object(deploy, "ready", side_effect=ready or (lambda _, backend: self.events.append(f"ready:{backend}"))),
        ):
            deploy.release(self.args)

    def test_release_observes_all_gates_in_order(self):
        self.release(["a" * 40, "b" * 40])
        self.assertEqual(self.events, ["migration", "backend-id", "ready:True",
                                       "ready:True", "frontend-id", "ready:False"])

    def test_waits_for_both_ci_tags(self):
        self.release(["a" * 40, None])
        self.assertEqual(self.events, [])
        self.api.deploy.assert_not_called()

    def test_tag_alone_cannot_trigger_a_deployment(self):
        self.release(["a" * 40, "b" * 40], ci_passed=False)
        self.assertEqual(self.events, [])
        self.api.deploy.assert_not_called()

    def test_migration_failure_prevents_both_deployments(self):
        def fail(*_):
            raise deploy.ReleaseError("migration")
        with self.assertRaises(deploy.ReleaseError):
            self.release(["a" * 40, "b" * 40], migration=fail)
        self.api.deploy.assert_not_called()

    def test_backend_health_failure_prevents_frontend_deployment(self):
        def fail(*_, **__):
            raise deploy.ReleaseError("readiness")
        with self.assertRaises(deploy.ReleaseError):
            self.release(["a" * 40, "b" * 40], ready=fail)
        self.assertEqual(self.events, ["migration", "backend-id"])

    def test_dokploy_reports_terminal_state_under_commit_metadata(self):
        revision = "a" * 40
        api = Dokploy("http://127.0.0.1:3000", "test")
        api.records = Mock(side_effect=[
            [],
            [{"title": "Commit message", "description": f"Commit: {revision}", "status": "done"}],
        ])
        api.call = Mock()
        api.deploy("backend-id", "https://git.example/repo", revision, False)
        self.assertEqual(api.call.call_count, 2)

    def test_migration_requires_verified_backup(self):
        def docker(args, **_):
            if args[0] == "git" and "rev-parse" in args:
                return "a" * 40
            if args[:2] == ["docker", "run"]:
                self.assertEqual(args[-1], "status")
                return "MIGRATIONS_PENDING"
            if args[:2] == ["docker", "ps"]:
                return "a" * 12
            return ""
        with patch.object(deploy, "execute", side_effect=docker):
            with self.assertRaisesRegex(deploy.ReleaseError, "sauvegarde"):
                deploy.migrate("git.example", "a" * 40, "test", "backups")


if __name__ == "__main__":
    unittest.main()
