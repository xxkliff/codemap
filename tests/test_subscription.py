import json
import os
import subprocess
import sys
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from codemap import subscription


class SubscriptionProgramTest(unittest.TestCase):
    def test_request_goes_through_stdin_without_api_keys(self):
        code = "import os, sys; print(sys.stdin.buffer.read().decode(), os.environ.get('ANTHROPIC_API_KEY'))"
        with patch.dict(os.environ, {"ANTHROPIC_API_KEY": "sk-secret", "PYTHONIOENCODING": "utf-8"}):
            self.assertEqual(subscription.run(sys.executable, ["-c", code], text="вопрос", timeout=30)[1].strip(), "вопрос None")

    def test_timeout_stops_child_processes_too(self):
        # The child keeps the output pipe open, as the npm wrapper of Codex does.
        code = "import subprocess, sys; subprocess.run([sys.executable, '-c', 'import time; time.sleep(60)'])"
        started = time.monotonic()
        with self.assertRaises(subprocess.TimeoutExpired):
            subscription.run(sys.executable, ["-c", code], timeout=2)
        self.assertLess(time.monotonic() - started, 20)

    def test_only_a_subscription_counts_as_signed_in(self):
        cases = [
            ("claude", (0, '{"authMethod": "claude.ai"}', ""), True),
            ("claude", (0, '{"authMethod": "console"}', ""), False),
            ("claude", (1, '{"authMethod": "none"}', ""), False),
            ("claude", (0, "not json", ""), False),
            ("codex", (0, "", "Logged in using ChatGPT"), True),
            ("codex", (0, "", "Logged in using an API key"), False),
            ("codex", (1, "", "Not logged in"), False),
        ]
        for name, result, expected in cases:
            with self.subTest(name=name, result=result), patch("codemap.subscription.run", return_value=result):
                self.assertIs(subscription.signed_in(name, "program"), expected)

    def test_chosen_model_and_effort_reach_the_program(self):
        levels = [{"effort": name} for name in ("low", "high", "ultra")]
        cache = {"models": [
            {"slug": "gpt-a", "display_name": "GPT-A", "visibility": "list", "supported_reasoning_levels": levels, "default_reasoning_level": "low"},
            {"slug": "gpt-b", "display_name": "GPT-B", "visibility": "list", "supported_reasoning_levels": levels, "default_reasoning_level": "high"},
            {"slug": "gpt-hidden", "display_name": "H", "visibility": "hide", "supported_reasoning_levels": levels},
        ]}
        with TemporaryDirectory() as folder, patch.dict(os.environ, {"CODEX_HOME": folder}), \
                patch.dict(subscription._chosen, clear=True):
            self.assertEqual(subscription.command("codex"), subscription.ASK["codex"])  # no list: the default of the program
            (Path(folder) / "models_cache.json").write_text(json.dumps(cache), encoding="utf-8")
            self.assertEqual([item["id"] for item in subscription.models("codex")], ["gpt-a", "gpt-b"])
            self.assertEqual(subscription.models("codex")[0]["efforts"], ["low", "high"])
            subscription.choose("codex", "gpt-b", "max")  # the level is gone: the usual one of this model
            sent = subscription.command("codex")
            self.assertEqual(sent[:5], ["exec", "--model", "gpt-b", "-c", "model_reasoning_effort=high"])
            self.assertEqual(sent[-1], "-")
            self.assertIn("model_reasoning_effort=low", subscription.command("codex", light=True))
            subscription.choose("claude", "claude-opus-5-5", "low")
            self.assertEqual(subscription.command("claude")[:5], ["-p", "--model", "claude-opus-5-5", "--effort", "low"])
            subscription.choose("claude", "claude-opus-5-5", "max")
            self.assertEqual(subscription.command("claude", light=True)[4], "low")
            self.assertEqual(subscription.command("claude")[4], "max")
            subscription.choose("claude", "retired", "low")
            self.assertIn("claude-sonnet-5-5", subscription.command("claude"))

    def test_claude_reports_its_answer_with_tokens_and_errors_stay_readable(self):
        usage = {"input_tokens": 2, "cache_creation_input_tokens": 900, "cache_read_input_tokens": 50, "output_tokens": 9}
        reply = json.dumps({"type": "result", "result": '{"ok": true}', "usage": usage})
        with patch("codemap.subscription.find", return_value="program"):
            with patch("codemap.subscription.run", return_value=(0, reply, "")):
                self.assertEqual(subscription.ask("claude", "q", 5), (
                    '{"ok": true}', {"input_tokens": 952, "cached_tokens": 50, "output_tokens": 9},
                ))
                self.assertEqual(subscription.ask("codex", "q", 5), (reply, {}))
            for spent in ({}, {"usage": None}, {"usage": {"input_tokens": 2}}):
                with patch("codemap.subscription.run", return_value=(0, json.dumps({"result": '{"ok": true}', **spent}), "")):
                    self.assertEqual(subscription.ask("claude", "q", 5), ('{"ok": true}', {}))
            failed = json.dumps({"result": "Usage limit reached", "usage": usage})
            with patch("codemap.subscription.run", return_value=(1, failed, "")):
                with self.assertRaisesRegex(subscription.SubscriptionError, "не ответил: Usage limit reached"):
                    subscription.ask("claude", "q", 5)

    def test_model_gets_no_tools_or_connected_apps(self):
        claude, codex = subscription.ASK["claude"], subscription.ASK["codex"]
        self.assertEqual(claude[claude.index("--tools") + 1], "")
        disabled = {codex[index + 1] for index, part in enumerate(codex) if part == "--disable"}
        self.assertLessEqual({"shell_tool", "unified_exec", "apps", "plugins"}, disabled)
        self.assertEqual(codex[codex.index("--sandbox") + 1], "read-only")


if __name__ == "__main__":
    unittest.main()
