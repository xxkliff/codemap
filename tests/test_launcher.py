import os
import socket
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError, URLError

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

    def test_save_key_keeps_other_lines_and_replaces_old_key(self):
        self.path.write_text("# my note\nCODEMAP_LLM_API_KEY=old\nCODEMAP_LLM_MODEL=deepseek-v4-pro\n", encoding="utf-8")
        launcher.save_key(self.path, "sk-new")
        values = launcher.parse_settings(self.path.read_text(encoding="utf-8"))
        self.assertEqual(values, {"CODEMAP_LLM_API_KEY": "sk-new", "CODEMAP_LLM_MODEL": "deepseek-v4-pro"})
        self.assertIn("# my note", self.path.read_text(encoding="utf-8"))

    def test_save_key_creates_documented_file(self):
        launcher.save_key(self.path, "sk-first")
        text = self.path.read_text(encoding="utf-8")
        self.assertEqual(launcher.parse_settings(text)[launcher.KEY_NAME], "sk-first")
        self.assertIn("platform.deepseek.com", text)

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

    def test_mask_hides_most_of_the_key(self):
        self.assertEqual(launcher.mask("sk-1234567890abcd"), "sk-…abcd")
        self.assertEqual(launcher.mask("short"), "***")


class KeyPromptTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.directory / launcher.SETTINGS_NAME
        self.enterContext(patch.dict(os.environ, {}, clear=False))
        os.environ.pop(launcher.KEY_NAME, None)
        self.enterContext(patch("builtins.print"))

    def test_valid_key_is_saved_and_exported(self):
        with patch("builtins.input", return_value=" sk-valid-key-123456 "), patch.object(
            launcher, "check_key", return_value=True,
        ):
            self.assertTrue(launcher.prompt_for_key(self.path))
        self.assertEqual(os.environ[launcher.KEY_NAME], "sk-valid-key-123456")
        self.assertEqual(launcher.parse_settings(self.path.read_text(encoding="utf-8"))[launcher.KEY_NAME], "sk-valid-key-123456")

    def test_rejected_key_is_asked_again(self):
        with patch("builtins.input", side_effect=["sk-bad", "sk-good-key-123456"]), patch.object(
            launcher, "check_key", side_effect=[False, True],
        ):
            self.assertTrue(launcher.prompt_for_key(self.path))
        self.assertEqual(os.environ[launcher.KEY_NAME], "sk-good-key-123456")

    def test_enter_skips_without_writing(self):
        with patch("builtins.input", return_value=""):
            self.assertFalse(launcher.prompt_for_key(self.path))
        self.assertFalse(self.path.exists())
        self.assertNotIn(launcher.KEY_NAME, os.environ)

    def test_closed_input_skips_instead_of_crashing(self):
        # Windows reports stdin=NUL as a terminal; input() then hits EOF.
        for error in (EOFError, KeyboardInterrupt):
            with self.subTest(error=error.__name__), patch("builtins.input", side_effect=error):
                self.assertFalse(launcher.prompt_for_key(self.path))
        self.assertFalse(self.path.exists())

    def test_interactive_is_false_when_stdin_is_unusable(self):
        with patch.object(launcher.sys, "stdin", None):
            self.assertFalse(launcher.interactive())

        class Broken:
            def isatty(self):
                raise ValueError("I/O operation on closed file")

        with patch.object(launcher.sys, "stdin", Broken()):
            self.assertFalse(launcher.interactive())

    def test_unverifiable_key_is_still_saved(self):
        with patch("builtins.input", return_value="sk-offline-key-123456"), patch.object(
            launcher, "check_key", return_value=None,
        ):
            self.assertTrue(launcher.prompt_for_key(self.path))
        self.assertTrue(self.path.exists())


class CheckKeyTests(unittest.TestCase):
    def test_only_401_means_invalid(self):
        with patch("codemap.launcher.urlopen", side_effect=HTTPError("u", 401, "x", {}, None)):
            self.assertIs(launcher.check_key("k", "https://api.example"), False)
        with patch("codemap.launcher.urlopen", side_effect=HTTPError("u", 500, "x", {}, None)):
            self.assertIsNone(launcher.check_key("k", "https://api.example"))
        with patch("codemap.launcher.urlopen", side_effect=URLError("offline")):
            self.assertIsNone(launcher.check_key("k", "https://api.example"))

    def test_request_targets_models_with_bearer_token(self):
        with patch("codemap.launcher.urlopen") as transport:
            self.assertIs(launcher.check_key("sk-1", "https://api.deepseek.com/"), True)
        request, = transport.call_args.args
        self.assertEqual(request.full_url, "https://api.deepseek.com/models")
        self.assertEqual(request.get_header("Authorization"), "Bearer sk-1")


class PortTests(unittest.TestCase):
    def test_busy_preferred_port_falls_back_to_another(self):
        with socket.socket() as busy:
            busy.bind(("127.0.0.1", 0))
            busy.listen()
            taken = busy.getsockname()[1]
            chosen = launcher.free_port(taken)
        self.assertNotEqual(chosen, taken)
        self.assertGreater(chosen, 0)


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


class PortableMessageTests(unittest.TestCase):
    def test_missing_key_in_portable_mode_explains_where_to_put_it(self):
        from codemap import qa

        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud", "CODEMAP_PORTABLE": "1"}):
            with self.assertRaises(qa.ModelUnavailable) as caught:
                qa.request_model(qa.ModelAnswer, "s", {}, context_length=1, output_length=1, example={})
        self.assertIn("settings.env", caught.exception.reason)


if __name__ == "__main__":
    unittest.main()
