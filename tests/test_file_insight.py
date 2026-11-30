import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from codemap import repository, storage
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/insight", "sha": "3" * 40}
FILES = [
    repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    pass\n"),
    repository.SourceFile("pkg/main.py", "from pkg.errors import AppError\n\n\ndef run():\n    raise AppError()\n"),
]
INSIGHT = {
    "title": "Ошибки программы",
    "kind": "Ошибки и исключения",
    "purpose": "Здесь описаны ошибки, которые использует программа.",
    "parts": [
        {"name": "AppError", "summary": "Общая ошибка приложения."},
        {"name": "invented_function", "summary": "Такой функции в файле нет."},
    ],
    "flow": "Эту ошибку выбрасывает main.py.",
}


def completion(result):
    return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode())


class FileInsightTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "insight.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

        def reply(request, **_):
            self.prompts.append(json.loads(json.loads(request.data)["messages"][-1]["content"]))
            return completion(INSIGHT)

        self.transport.side_effect = reply

    def get(self, path="pkg/errors.py"):
        return self.client.get("/map/file-insight", params={**SNAPSHOT, "path": path})

    def test_graph_response_points_to_the_insight_endpoint_for_this_snapshot(self):
        url = self.client.get("/map/import-graph", params=SNAPSHOT).json()["insight_url"]
        parts = urlsplit(url)
        self.assertEqual(parts.path, "/map/file-insight")
        self.assertEqual(parse_qs(parts.query), {"repository": [SNAPSHOT["repository"]], "sha": [SNAPSHOT["sha"]]})

    def test_insight_is_built_from_code_and_links_and_unknown_parts_are_dropped(self):
        result = self.get()
        self.assertEqual(result.status_code, 200)
        data = result.json()
        self.assertTrue(data["available"])
        self.assertEqual(data["insight"]["title"], "Ошибки программы")
        self.assertEqual([part["name"] for part in data["insight"]["parts"]], ["AppError"])
        prompt = self.prompts[0]
        self.assertEqual(prompt["symbols"], ["AppError"])
        self.assertEqual(prompt["imported_by"], [{"file": "pkg/main.py", "names": ["AppError"]}])
        self.assertIn("class AppError", prompt["code"])

    def test_second_request_comes_from_the_cache_without_calling_the_model(self):
        self.get()
        self.transport.reset_mock()
        again = self.get()
        self.assertEqual(again.json()["insight"]["title"], "Ошибки программы")
        self.transport.assert_not_called()

    def test_without_a_key_nothing_is_sent_and_the_reason_is_explained(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud"}):
            data = self.get().json()
        self.assertFalse(data["available"])
        self.assertIn("ключ", data["reason"])
        self.transport.assert_not_called()

    def test_unknown_file_and_changed_snapshot_are_reported(self):
        self.assertEqual(self.get("pkg/none.py").status_code, 404)
        storage.save_snapshot(self.database, SNAPSHOT["repository"], "4" * 40, FILES)
        self.assertEqual(self.get().status_code, 409)

    def test_malformed_model_reply_is_a_clear_error_and_is_not_cached(self):
        self.transport.side_effect = lambda *_, **__: completion({"title": "только заголовок"})
        self.assertEqual(self.get().status_code, 502)
        self.transport.side_effect = lambda *_, **__: completion(INSIGHT)
        self.assertEqual(self.get().status_code, 200)


if __name__ == "__main__":
    unittest.main()
