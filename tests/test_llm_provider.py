import json
import os
import sys
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from fastapi.testclient import TestClient

from codemap import qa, repository, storage, subscription
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/provider", "sha": "5" * 40}
FILES = [
    repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    pass\n"),
    repository.SourceFile("pkg/main.py", "from pkg.errors import AppError\n\n\ndef run():\n    raise AppError()\n"),
]
INSIGHT = {"title": "Ошибки", "kind": "Ошибки", "purpose": "Описывает ошибки.", "parts": [], "flow": ""}


def cloud_body(result):
    return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode())


def local_body(result):
    return BytesIO(json.dumps({"message": {"content": json.dumps(result)}}).encode())


class ProviderSelectionTest(unittest.TestCase):
    def setUp(self):
        self.addCleanup(qa.choose_provider, None)
        self.addCleanup(qa.choose_thorough, "local", None)
        self.addCleanup(qa.choose_thorough, "cloud", None)
        qa.choose_provider(None)

    def test_without_a_choice_the_key_decides(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "sk-x", "CODEMAP_LLM_PROVIDER": ""}):
            self.assertEqual(qa.provider(), "cloud")
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": ""}):
            self.assertEqual(qa.provider(), "local")

    def test_environment_and_interface_choice_override_the_key(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "sk-x", "CODEMAP_LLM_PROVIDER": "local"}):
            self.assertEqual(qa.provider(), "local")
            qa.choose_provider("cloud")
            self.assertEqual(qa.provider(), "cloud")

    def test_cloud_without_a_key_explains_what_is_missing(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud"}):
            self.assertIn("settings.env", qa.provider_problem())
            with self.assertRaises(qa.ModelUnavailable):
                qa.request_model(qa.ModelAnswer, "s", {}, context_length=1, output_length=1, example={})


class SwitchableModelTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_PROVIDER": "", "CODEMAP_ANSWER_STYLE": "", "CODEMAP_PLANNING": "",
            "CODEMAP_OLLAMA_URL": "http://ollama.test", "CODEMAP_OLLAMA_MODEL": "tiny:1b", "CODEMAP_PORTABLE": "",
        }))
        self.addCleanup(qa.choose_provider, None)
        self.addCleanup(qa.choose_thorough, "local", None)
        self.addCleanup(qa.choose_thorough, "cloud", None)
        self.addCleanup(qa.choose_thorough, "claude", None)
        self.addCleanup(qa.choose_thorough, "codex", None)
        self.enterContext(patch("codemap.subscription.find", return_value=None))  # tests never start the real programs
        self.database = Path(self.enterContext(TemporaryDirectory())) / "provider.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.endpoints = []
        self.prompts = []
        self.transport.side_effect = self.reply

    def reply(self, request, **_):
        url = request.full_url
        self.endpoints.append(url)
        if url.endswith("/api/tags"):
            return BytesIO(json.dumps({"models": [{"name": "tiny:1b"}]}).encode())
        payload = json.loads(request.data)
        prompt = json.loads(payload["messages"][-1]["content"])
        self.prompts.append(prompt)
        body = cloud_body if url.endswith("/chat/completions") else local_body
        return body(json.loads(self.result(prompt)))

    def result(self, prompt):
        if "files" in prompt:
            return json.dumps({"keywords": ["AppError"], "paths": ["pkg/errors.py"]})
        if "code" in prompt:
            return json.dumps(INSIGHT)
        chunk = prompt["chunks"][0]
        return json.dumps({"answer": "Ошибка описана в классе AppError.", "citations": [
            {"chunk_id": chunk["id"], "start_line": chunk["start_line"], "end_line": chunk["start_line"]},
        ]})

    def switch(self, name):
        response = self.client.put("/llm", json={"provider": name})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def ask(self):
        return self.client.post("/question", json={**SNAPSHOT, "question": "где описана AppError?"})

    def insight(self):
        return self.client.get("/map/file-insight", params={**SNAPSHOT, "path": "pkg/errors.py"})

    def test_every_feature_works_on_either_model(self):
        for name, marker in (("cloud", "/chat/completions"), ("local", "/api/chat")):
            with self.subTest(provider=name):
                self.switch(name)
                self.client.put("/llm", json={"thorough": True})
                self.endpoints.clear()
                self.prompts.clear()
                with closing(storage.connect(self.database)) as connection, connection:
                    connection.execute("DELETE FROM file_insight")  # saved descriptions would hide the model call
                answer = self.ask().json()
                insight = self.insight().json()
                self.assertIn("AppError", answer["answer"])
                self.assertTrue(answer["sources"])
                self.assertTrue(insight["available"])
                self.assertEqual(insight["insight"]["title"], "Ошибки")
                calls = [url for url in self.endpoints if not url.endswith("/api/tags")]
                self.assertTrue(calls)
                self.assertTrue(all(url.endswith(marker) for url in calls), calls)
                # planning, the detailed answer and the file description each reached the model
                self.assertTrue(any("files" in prompt for prompt in self.prompts))
                self.assertTrue(any("history" in prompt for prompt in self.prompts))
                self.assertTrue(any("code" in prompt for prompt in self.prompts))

    def test_every_feature_works_on_a_subscription(self):
        def ask(name, text, timeout, light):
            names.append(name)
            prompt = json.loads(text.rsplit("\nДанные: ", 1)[1])
            self.assertIs(light, "files" in prompt)  # only planning goes at the low effort
            return f"```json\n{self.result(prompt)}\n```", {"input_tokens": 10, "output_tokens": 2}

        with patch("codemap.subscription.find", return_value="program"), \
                patch("codemap.subscription.signed_in", return_value=True), patch("codemap.subscription.ask", ask):
            for name in qa.SUBSCRIPTIONS:
                with self.subTest(provider=name):
                    names = []
                    self.assertEqual(self.switch(name)["active"], name)
                    self.endpoints.clear()
                    with closing(storage.connect(self.database)) as connection, connection:
                        connection.execute("DELETE FROM file_insight")
                    self.assertTrue(self.ask().json()["sources"])
                    self.assertEqual(self.insight().json()["insight"]["title"], "Ошибки")
                    self.assertEqual(names, [name] * 3)  # planning, the answer, the file description
                    self.assertEqual(self.endpoints, [])
        usage = self.client.get("/llm/usage").json()
        plan = next(row for row in usage if row["request"] == "План поиска" and row["model"].startswith("claude"))
        self.assertEqual(plan["model"], "claude-sonnet-5-5 (low)")
        answer = next(row for row in usage if row["request"] == "Ответ на вопрос" and row["model"].startswith("claude"))
        self.assertEqual(answer["model"], "claude-sonnet-5-5 (high)")
        self.assertEqual((plan["requests"], plan["input_tokens"], plan["output_tokens"]), (1, 10, 2))

    def test_tokens_are_counted_with_retries_and_strange_reports_do_no_harm(self):
        good = {"choices": [{"message": {"content": json.dumps(INSIGHT)}}]}
        bodies = [
            {"choices": [{"message": {"content": "not json"}}], "usage": {"prompt_tokens": 100, "completion_tokens": 5}},
            {**good, "usage": {"prompt_tokens": 100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 60}}},
            {**good, "usage": {"prompt_tokens": None, "completion_tokens": "20", "prompt_tokens_details": None}},
        ]
        self.switch("cloud")
        self.transport.side_effect = lambda *_, **__: BytesIO(json.dumps(bodies.pop(0)).encode())
        for path in ("pkg/errors.py", "pkg/main.py"):
            data = self.client.get("/map/file-insight", params={**SNAPSHOT, "path": path}).json()
            self.assertEqual(data["insight"]["title"], "Ошибки")
        row, = self.client.get("/llm/usage").json()
        self.assertEqual(row, {
            "request": "Объяснение файла", "model": "deepseek-flash", "requests": 3, "retries": 1,
            "input_tokens": 200, "cached_tokens": 60, "output_tokens": 25,
        })

    def test_subscription_failure_is_shown_to_the_user(self):
        self.switch("claude")
        self.assertIn("не установлена", self.insight().json()["reason"])
        with patch("codemap.subscription.find", return_value="program"), \
                patch("codemap.subscription.run", return_value=(1, "Usage limit reached\n", "")):
            response = self.insight()
        self.assertEqual(response.status_code, 503)
        self.assertIn("Usage limit reached", response.json()["detail"])

    def test_model_and_effort_are_chosen_and_survive_a_restart(self):
        self.enterContext(patch.dict(subscription._chosen, clear=True))
        self.switch("local")
        choice = {"provider": "claude", "model": "claude-opus-5-5", "effort": "max"}
        data = self.client.post("/llm/options", json=choice).json()
        self.assertEqual(data["active"], "local")
        for bad in ({"model": "--dangerous"}, {"effort": "ultra"}, {"provider": "cloud"}):
            with self.subTest(**bad):
                self.assertEqual(self.client.post("/llm/options", json={**choice, **bad}).status_code, 422)
        subscription._chosen.clear()
        with TestClient(create_app(self.database)) as restarted:
            claude = next(item for item in restarted.get("/llm").json()["providers"] if item["id"] == "claude")
        self.assertEqual((claude["options"]["model"], claude["options"]["effort"]), ("claude-opus-5-5", "max"))

    def test_sign_in_starts_from_the_site(self):
        self.assertEqual(self.client.post("/llm/login", json={"provider": "claude"}).status_code, 503)
        self.assertEqual(self.client.post("/llm/login", json={"provider": "cloud"}).status_code, 422)
        self.addCleanup(subscription.close)
        sleeper = {"claude": ["-c", "import time; time.sleep(60)"]}
        with patch("codemap.subscription.find", return_value=sys.executable), \
                patch("codemap.subscription.signed_in", return_value=False) as signed_in, \
                patch.dict(subscription.LOGIN, sleeper):
            data = self.client.post("/llm/login", json={"provider": "claude"}).json()
            self.assertEqual(self.states(data), {"claude": "signing_in", "codex": "signed_out"})
            signed_in.return_value = True
            self.assertEqual(self.states(self.client.get("/llm").json())["claude"], "ready")

    def connect(self, **values):
        body = {"base_url": "https://any.example/v1", "key": "sk-new-key-123456", "model": "any-model", **values}
        return self.client.post("/llm/service", json=body)

    def test_any_service_is_connected_on_the_site(self):
        folder = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch("codemap.launcher.app_dir", return_value=folder))
        self.enterContext(patch.dict(os.environ, {"CODEMAP_PORTABLE": "1"}))
        self.switch("local")
        sent = []

        def service(request, **_):
            if request.full_url.endswith("/api/tags"):
                return BytesIO(b'{"models": []}')
            sent.append((request.full_url, request.get_header("Authorization"), json.loads(request.data)["model"]))
            return cloud_body({"ok": True})

        self.transport.side_effect = service
        response = self.connect(base_url="https://any.example/v1/chat/completions", key=" sk-new-key-123456\n")
        self.assertEqual(response.json()["active"], "cloud")
        self.assertNotIn("sk-new", response.text)
        self.assertEqual(sent, [("https://any.example/v1/chat/completions", "Bearer sk-new-key-123456", "any-model")])
        saved = (folder / "settings.env").read_text(encoding="utf-8")
        for line in (
            "CODEMAP_LLM_API_KEY=sk-new-key-123456", "CODEMAP_LLM_BASE_URL=https://any.example/v1", "CODEMAP_LLM_MODEL=any-model",
        ):
            self.assertIn(f"\n{line}\n", saved)

        # the saved key is used again only for the address it was entered for
        self.assertEqual(self.connect(key="", model="other-model").status_code, 200)
        self.assertEqual(sent[-1][1:], ("Bearer sk-new-key-123456", "other-model"))
        saved = (folder / "settings.env").read_text(encoding="utf-8")
        sent.clear()
        for bad in (
            {"key": "", "base_url": "https://evil.example/v1"}, {"base_url": "http://any.example/v1"},
            {"base_url": "file:///etc"}, {"base_url": "https://[broken"}, {"key": "sk-good\nCODEMAP_LLM_MODEL=x"},
            {"key": "ключ-по-русски"}, {"model": "a\nb"}, {"model": ""},
        ):
            with self.subTest(**bad):
                self.assertEqual(self.connect(**bad).status_code, 422)
        self.assertEqual(sent, [])
        self.transport.side_effect = HTTPError("u", 401, "x", {}, BytesIO(b"{}"))
        self.assertIn("Ключ API не принят", self.connect(key="sk-rejected").json()["detail"])
        self.assertEqual(os.environ["CODEMAP_LLM_API_KEY"], "sk-new-key-123456")
        self.assertEqual((folder / "settings.env").read_text(encoding="utf-8"), saved)

    def test_connection_works_until_restart_when_it_cannot_be_saved(self):
        self.transport.side_effect = lambda request, **_: (
            BytesIO(b"{}") if request.full_url.endswith("/api/tags") else cloud_body({"ok": True}))
        with patch("codemap.launcher.save_settings") as save:
            self.assertIn("до перезапуска", self.connect().json()["note"])
        save.assert_not_called()

    def test_parameters_a_model_refuses_are_dropped_once(self):
        self.enterContext(patch.dict(qa._rejected, clear=True))
        bodies = []

        def service(request, **_):
            body = json.loads(request.data)
            bodies.append(body)
            for name in ("max_tokens", "temperature"):
                if name in body:
                    error = json.dumps({"error": {"message": f"Unsupported parameter: '{name}'"}}).encode()
                    raise HTTPError("u", 400, "x", {}, BytesIO(error))
            return cloud_body({"ok": True})

        self.transport.side_effect = service
        check = ("https://any.example/v1", "k", "reasoning-model")
        qa.check_service(*check)
        self.assertEqual(len(bodies), 3)
        self.assertGreater(bodies[-1]["max_completion_tokens"], 1000)
        qa.check_service(*check)
        self.assertEqual(len(bodies), 4)
        self.transport.side_effect = HTTPError("u", 400, "x", {}, BytesIO(b'{"error": {"message": "bad model name"}}'))
        with self.assertRaises(qa.ModelUnavailable) as caught:
            qa.check_service(*check)
        self.assertIn("bad model name", caught.exception.reason)

    def test_models_of_the_service_are_listed(self):
        self.transport.side_effect = lambda *_, **__: BytesIO(b'{"data": [{"id": "b"}, {"id": "a"}]}')
        response = self.client.post("/llm/models", json={"base_url": "https://any.example/v1", "key": "sk-1"})
        self.assertEqual(response.json(), ["a", "b"])
        self.assertEqual(self.transport.call_args.args[0].full_url, "https://any.example/v1/models")

    def test_local_model_is_chosen_from_the_installed_ones(self):
        tags = json.dumps({"models": [{"name": "tiny:1b"}, {"name": "mine:7b"}]}).encode()
        self.transport.side_effect = lambda *_, **__: BytesIO(tags)
        data = self.client.put("/llm", json={"provider": "local", "local_model": "mine:7b"}).json()
        local = next(item for item in data["providers"] if item["id"] == "local")
        self.assertEqual((data["active"], local["model"], local["models"]), ("local", "mine:7b", ["mine:7b", "tiny:1b"]))
        self.assertEqual(self.client.put("/llm", json={"local_model": "absent"}).status_code, 422)

    def states(self, data):
        return {item["id"]: item["state"] for item in data["providers"] if item.get("kind") == "subscription"}

    def test_local_model_is_light_by_default_and_thorough_on_request(self):
        self.switch("local")
        self.assertFalse(qa.thorough())
        self.assertFalse(qa.planning_enabled())
        self.assertFalse(qa.detailed_answers())
        self.assertTrue(self.client.put("/llm", json={"thorough": True}).json()["thorough"])
        self.assertTrue(qa.planning_enabled() and qa.detailed_answers())
        self.switch("cloud")
        self.assertTrue(qa.thorough())

    def test_light_local_answer_makes_one_model_call_and_keeps_the_model_loaded(self):
        self.switch("local")
        self.endpoints.clear()
        self.prompts.clear()
        self.assertIn("AppError", self.ask().json()["answer"])
        chat = [url for url in self.endpoints if url.endswith("/api/chat")]
        self.assertLessEqual(len(chat), 1)
        sent = json.loads(self.transport.call_args_list[-1].args[0].data)
        self.assertEqual(sent["keep_alive"], "30m")

    def test_thorough_choice_is_saved_per_model(self):
        self.switch("local")
        self.client.put("/llm", json={"thorough": True})
        self.assertEqual(storage.app_setting(self.database, "llm_thorough_local"), "1")
        qa.choose_thorough("local", None)
        with TestClient(create_app(self.database)):
            self.assertTrue(qa.thorough())

    def test_choice_is_saved_and_survives_a_restart(self):
        self.switch("local")
        self.assertEqual(storage.app_setting(self.database, "llm_provider"), "local")
        qa.choose_provider(None)
        with TestClient(create_app(self.database)) as restarted:
            self.assertEqual(restarted.get("/llm").json()["active"], "local")

    def test_status_reports_readiness_of_both_models(self):
        data = self.client.get("/llm").json()
        by_id = {item["id"]: item for item in data["providers"]}
        self.assertEqual(data["active"], "cloud")
        self.assertTrue(by_id["cloud"]["ready"])
        self.assertTrue(by_id["local"]["ready"])
        self.transport.side_effect = URLError("down")
        local = {item["id"]: item for item in self.client.get("/llm").json()["providers"]}["local"]
        self.assertFalse(local["ready"])
        self.assertIn("Ollama", local["detail"])

    def test_missing_local_model_tells_how_to_install_it(self):
        self.switch("local")
        self.transport.side_effect = lambda *_, **__: BytesIO(json.dumps({"models": []}).encode())
        local = {item["id"]: item for item in self.client.get("/llm").json()["providers"]}["local"]
        self.assertFalse(local["ready"])
        self.assertIn("ollama pull tiny:1b", local["detail"])

    def test_unreachable_local_model_is_a_clear_error_not_a_crash(self):
        self.switch("local")
        self.transport.side_effect = URLError("refused")
        response = self.insight()
        self.assertEqual(response.status_code, 503)
        self.assertIn("Ollama", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
