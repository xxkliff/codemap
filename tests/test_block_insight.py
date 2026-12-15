import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import urlsplit

from fastapi.testclient import TestClient

from codemap import overview, repository, storage
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/block", "sha": "5" * 40}
FILES = [
    repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    pass\n"),
    repository.SourceFile("pkg/main.py", '"""Запуск."""\nfrom pkg.errors import AppError\n\n\ndef run():\n    raise AppError()\n'),
]
OVERVIEW = overview.GraphOverview(
    files=[overview.FileRole(path="pkg/main.py", name="Запуск из консоли", role="entry")],
    groups=[
        overview.FileGroup(name="Запуск", description="Принимает команды.", paths=["pkg/main.py"]),
        overview.FileGroup(name="Ошибки", description="Описывает ошибки.", paths=["pkg/errors.py"]),
    ],
    reading_order=["pkg/main.py"],
)
INSIGHT = {
    "purpose": "Запускает программу.",
    "tasks": [{"title": "Запуск", "summary": "main.py вызывает run."}],
    "flow": "Берёт ошибки из блока «Ошибки».",
    "start": "Начните с main.py.",
}


class BlockInsightTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "block.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        storage.save_graph_overview(self.database, **SNAPSHOT, overview=OVERVIEW.model_dump_json())
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

        def reply(request, **_):
            self.prompts.append(json.loads(json.loads(request.data)["messages"][-1]["content"]))
            return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(INSIGHT)}}]}).encode())

        self.transport.side_effect = reply

    def get(self, name="Запуск"):
        return self.client.get("/map/block-insight", params={**SNAPSHOT, "name": name})

    def test_graph_response_points_to_the_block_endpoint(self):
        url = self.client.get("/map/import-graph", params=SNAPSHOT).json()["block_insight_url"]
        self.assertEqual(urlsplit(url).path, "/map/block-insight")

    def test_model_gets_the_files_and_links_of_the_block_and_the_answer_is_cached(self):
        data = self.get().json()
        self.assertEqual(data["insight"]["purpose"], "Запускает программу.")
        prompt = self.prompts[0]
        self.assertEqual(prompt["files"], [{"path": "pkg/main.py", "name": "Запуск из консоли", "doc": "Запуск.", "symbols": ["run"]}])
        self.assertEqual(prompt["uses"], [{"block": "Ошибки", "imports": 1, "names": ["AppError"]}])
        self.assertEqual(prompt["used_by"], [])
        self.transport.reset_mock()
        self.assertEqual(self.get().json(), data)
        self.transport.assert_not_called()

    def test_unknown_block_is_not_sent_to_the_model(self):
        self.assertEqual(self.get("Нет такого").status_code, 404)
        self.transport.assert_not_called()


if __name__ == "__main__":
    unittest.main()
