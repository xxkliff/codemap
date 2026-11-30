import json
import os
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient

from codemap import qa, repository, storage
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
        if "files" in prompt:
            return body({"keywords": ["AppError"], "paths": ["pkg/errors.py"]})
        if "code" in prompt:
            return body(INSIGHT)
        chunk = prompt["chunks"][0]
        return body({"answer": "Ошибка описана в классе AppError.", "citations": [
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
