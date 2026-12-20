import os
import socket
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from codemap import launcher


class SettingsFileTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.directory / launcher.SETTINGS_NAME
        self.enterContext(patch.dict(os.environ, {}, clear=False))
        for name in (launcher.KEY_NAME, "CODEMAP_LLM_MODEL"):
            os.environ.pop(name, None)

    def test_parse_ignores_comments_blank_lines_and_quotes(self):
        text = "﻿# комментарий\n\nCODEMAP_LLM_API_KEY = \"sk-abc\"\nCODEMAP_LLM_MODEL=deepseek-flash\nмусор\n"
        self.assertEqual(
            launcher.parse_settings(text), {"CODEMAP_LLM_API_KEY": "sk-abc", "CODEMAP_LLM_MODEL": "deepseek-flash"},
        )

    def test_save_keeps_other_lines_and_replaces_old_values(self):
        self.path.write_text("# my note\nCODEMAP_LLM_API_KEY=old\nCODEMAP_LLM_MODEL=deepseek-v4-pro\n", encoding="utf-8")
        launcher.save_settings(self.path, {launcher.KEY_NAME: "sk-new"})
        values = launcher.parse_settings(self.path.read_text(encoding="utf-8"))
        self.assertEqual(values, {"CODEMAP_LLM_API_KEY": "sk-new", "CODEMAP_LLM_MODEL": "deepseek-v4-pro"})
        self.assertIn("# my note", self.path.read_text(encoding="utf-8"))

    def test_save_creates_documented_file(self):
        launcher.save_settings(self.path, {launcher.KEY_NAME: "sk-first", "CODEMAP_LLM_MODEL": "any-model"})
        text = self.path.read_text(encoding="utf-8")
        self.assertEqual(launcher.parse_settings(text)[launcher.KEY_NAME], "sk-first")
        self.assertIn("\nCODEMAP_LLM_MODEL=any-model\n", text)

    def test_environment_wins_over_file(self):
        self.path.write_text("CODEMAP_LLM_API_KEY=from-file\nCODEMAP_LLM_MODEL=from-file\n", encoding="utf-8")
        os.environ["CODEMAP_LLM_MODEL"] = "from-env"
        launcher.load_settings(self.path)
        self.assertEqual(os.environ["CODEMAP_LLM_MODEL"], "from-env")
        self.assertEqual(os.environ[launcher.KEY_NAME], "from-file")

    def test_empty_key_in_template_is_not_loaded(self):
        self.path.write_text(launcher.SETTINGS_TEMPLATE, encoding="utf-8")
        launcher.load_settings(self.path)
        self.assertNotIn(launcher.KEY_NAME, os.environ)


class PortTests(unittest.TestCase):
    def test_busy_preferred_port_falls_back_to_another(self):
        with socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen()
            taken = busy.getsockname()[1]
            chosen = launcher.free_port(taken)
        self.assertNotEqual(chosen, taken)
        self.assertGreater(chosen, 0)

    def test_server_on_all_addresses_is_not_covered(self):
        with socket.socket() as busy:
            busy.bind(("0.0.0.0", 0))
            busy.listen()
            self.assertNotEqual(launcher.free_port(busy.getsockname()[1]), busy.getsockname()[1])

    def test_address_has_a_name_and_no_number_on_port_80(self):
        with patch.object(launcher, "SITE_HOST", "codemap.localhost"):
            self.assertEqual(launcher.site_url(80), "http://codemap.localhost/")
            self.assertEqual(launcher.site_url(8002), "http://codemap.localhost:8002/")


class BundledGitTests(unittest.TestCase):
    def test_bundled_git_is_prepended_and_certificates_registered(self):
        with TemporaryDirectory() as temporary, patch.dict(os.environ, {"PATH": "/usr/bin"}):
            os.environ.pop("CODEMAP_GIT_CAINFO", None)
            root = Path(temporary)
            (root / "git" / "cmd").mkdir(parents=True)
            (root / "git" / "cmd" / "git.exe").write_bytes(b"")
            bundle = root / "git" / "mingw64" / "etc" / "ssl" / "certs" / "ca-bundle.crt"
            bundle.parent.mkdir(parents=True)
            bundle.write_text("cert")
            launcher.use_bundled_git(root)
            self.assertTrue(os.environ["PATH"].startswith(str(root / "git" / "cmd")))
            self.assertEqual(os.environ["CODEMAP_GIT_CAINFO"], str(bundle))

    def test_missing_bundle_leaves_environment_alone(self):
        with TemporaryDirectory() as temporary, patch.dict(os.environ, {"PATH": "/usr/bin"}):
            launcher.use_bundled_git(Path(temporary))
            self.assertEqual(os.environ["PATH"], "/usr/bin")


class GitAvailabilityTests(unittest.TestCase):
    def test_nonzero_exit_means_git_is_unusable(self):
        # macOS without Command Line Tools: /usr/bin/git exists but exits with an error.
        failed = subprocess.CompletedProcess(["git"], 1)
        with patch("codemap.launcher.subprocess.run", return_value=failed):
            self.assertFalse(launcher.git_works())
        with patch("codemap.launcher.subprocess.run", side_effect=FileNotFoundError):
            self.assertFalse(launcher.git_works())
        with patch("codemap.launcher.subprocess.run", return_value=subprocess.CompletedProcess(["git"], 0)):
            self.assertTrue(launcher.git_works())

    def test_help_names_the_right_installer_per_platform(self):
        for platform, fragment in (("darwin", "xcode-select"), ("linux", "apt install git"), ("win32", "git-scm.com")):
            with self.subTest(platform=platform), patch.object(launcher.sys, "platform", platform):
                self.assertIn(fragment, launcher.git_help())


class ConnectionResetNoiseTests(unittest.TestCase):
    def record(self, error):
        import logging
        return logging.LogRecord("asyncio", logging.ERROR, __file__, 1, "Exception in callback", None, (type(error), error, None))

    def test_closed_browser_connections_are_not_reported_as_errors(self):
        from codemap import launcher

        filter_ = launcher.ConnectionResetFilter()
        self.assertFalse(filter_.filter(self.record(ConnectionResetError(10054, "forcibly closed"))))
        self.assertFalse(filter_.filter(self.record(ConnectionAbortedError())))

    def test_other_errors_are_still_reported(self):
        from codemap import launcher

        filter_ = launcher.ConnectionResetFilter()
        self.assertTrue(filter_.filter(self.record(RuntimeError("real problem"))))


class StartTests(unittest.TestCase):
    def test_start_without_a_key_never_waits_for_console_input(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        with patch.dict(os.environ, {launcher.KEY_NAME: ""}), patch.object(launcher, "app_dir", return_value=folder), \
                patch("builtins.input") as asked, patch("builtins.print"), patch("uvicorn.run") as served:
            self.assertEqual(launcher.main(["--no-browser", "--no-tray"]), 0)
        asked.assert_not_called()
        served.assert_called_once()


class StartPageTests(unittest.TestCase):
    def test_launch_opens_the_start_page_and_keeps_the_open_repository(self):
        from fastapi.testclient import TestClient

        from codemap import repository, storage
        from codemap.app import create_app

        folder = Path(self.enterContext(TemporaryDirectory()))
        with patch.object(launcher, "app_dir", return_value=folder), patch("builtins.print"), patch("uvicorn.run"), \
                patch.object(launcher, "open_browser_when_ready") as opened:
            launcher.main(["--no-tray"])
        self.assertRegex(opened.call_args.args[0], rf"^http://{launcher.SITE_HOST}(:\d+)?/\?start=1$")

        database = folder / "start.sqlite3"
        with TestClient(create_app(database)) as client:
            storage.save_snapshot(database, "owner/project", "a" * 40, [repository.SourceFile("main.py", "x = 1\n")])
            start = client.get("/workspace?start=1").json()
            self.assertIsNone(start["snapshot"])
            self.assertEqual([item["repository"] for item in start["catalog"]], ["owner/project"])
            self.assertEqual(client.get("/?start=1").status_code, 200)
            self.assertEqual(client.get("/workspace").json()["snapshot"]["repository"], "owner/project")


class PortableMessageTests(unittest.TestCase):
    def test_missing_key_in_portable_mode_explains_where_to_put_it(self):
        from codemap import qa

        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud", "CODEMAP_PORTABLE": "1"}):
            with self.assertRaises(qa.ModelUnavailable) as caught:
                qa.request_model(qa.ModelAnswer, "s", {}, context_length=1, output_length=1, example={})
        self.assertIn("settings.env", caught.exception.reason)


if __name__ == "__main__":
    unittest.main()
