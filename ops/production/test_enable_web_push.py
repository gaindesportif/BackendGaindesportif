import json
import unittest
from unittest.mock import Mock, patch

from enable_web_push import ReleaseError, configure


class EnableWebPushTests(unittest.TestCase):
    def setUp(self):
        self.revision = "a" * 40
        self.api = Mock()
        self.api.records.return_value = []
        self.application = {
            "appName": "gaindesportif-backend-goa1gt",
            "customGitBranch": f"deploy-{self.revision}",
            "autoDeploy": False,
            "env": "NODE_ENV=production\nDATABASE_URL=mock-database",
            "buildArgs": "EXISTING_ARG=preserved",
            "buildSecrets": None,
            "createEnvFile": False,
        }
        self.api.call.return_value = self.application

    def test_adds_keys_before_deploying_only_the_backend(self):
        key_pair = {"publicKey": "B" * 87, "privateKey": "a" * 43}
        with patch("enable_web_push.execute", side_effect=["a" * 12, json.dumps(key_pair)]):
            configure(self.api, "backend-id", self.revision)
        read, save, deploy = self.api.call.call_args_list
        self.assertEqual(read.args, ("application.one", {"applicationId": "backend-id"}))
        fields = save.kwargs["data"]
        self.assertEqual(save.args, ("application.saveEnvironment",))
        self.assertEqual(fields["applicationId"], "backend-id")
        self.assertEqual(fields["buildArgs"], self.application["buildArgs"])
        self.assertEqual(fields["buildSecrets"], self.application["buildSecrets"])
        self.assertEqual(fields["createEnvFile"], self.application["createEnvFile"])
        self.assertTrue(fields["env"].startswith("NODE_ENV=production\n"))
        self.assertIn(f'MEDIA_PUSH_PRIVATE_KEY={key_pair["privateKey"]}\n', fields["env"])
        self.assertIn("MEDIA_PUSH_SUBJECT=mailto:support@gaindesportif.com\n", fields["env"])
        self.assertEqual(deploy.args, ("application.deploy",))
        self.assertEqual(deploy.kwargs["data"]["applicationId"], "backend-id")

    def test_preserves_an_existing_key_pair_on_retry(self):
        self.application["env"] = (
            "DATABASE_URL=mock-database\n"
            f'MEDIA_PUSH_PUBLIC_KEY={"B" * 87}\n'
            f'MEDIA_PUSH_PRIVATE_KEY={"a" * 43}\n'
            "MEDIA_PUSH_SUBJECT=mailto:support@gaindesportif.com\n"
        )
        with patch("enable_web_push.execute") as docker:
            configure(self.api, "backend-id", self.revision)
        docker.assert_not_called()
        self.assertEqual([call.args[0] for call in self.api.call.call_args_list],
                         ["application.one", "application.deploy"])

    def test_stops_before_saving_when_the_settings_are_partial(self):
        self.application["env"] += "\nMEDIA_PUSH_PUBLIC_KEY=incomplete\n"
        with self.assertRaises(ReleaseError):
            configure(self.api, "backend-id", self.revision)
        self.api.call.assert_called_once()

    def test_refuses_to_change_a_different_service(self):
        self.application["appName"] = "another-service"
        with self.assertRaises(ReleaseError):
            configure(self.api, "backend-id", self.revision)
        self.api.call.assert_called_once()

    def test_refuses_to_replace_an_unreadable_environment(self):
        self.application["env"] = None
        with self.assertRaises(ReleaseError):
            configure(self.api, "backend-id", self.revision)
        self.api.call.assert_called_once()
