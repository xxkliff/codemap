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

SNAPSHOT = {"repository": "fixture/arrows", "sha": "9" * 40}
FILES = [
    repository.SourceFile("pkg/main.py", "from pkg.errors import AppError\n\n\ndef run():\n    raise AppError()\n"),
    repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    pass\n"),
]
OVERVIEW = overview.GraphOverview(
    version=overview.OVERVIEW_VERSION,
    files=[overview.FileRole(path="pkg/main.py", name="Запуск из консоли", role="entry")],
    groups=[
        overview.FileGroup(name="Запуск", description="Принимает команды.", paths=["pkg/main.py"]),
        overview.FileGroup(name="Ошибки", description="Описывает ошибки.", paths=["pkg/errors.py"]),
    ],
    reading_order=["pkg/main.py"],
)
INSIGHT = {
    "purpose": "Запуску нужна своя ошибка.",
    "items": [{"title": "AppError", "summary": "Её бросает run."}, {"title": "Выдумка", "summary": "Нет такого."}],
    "change": "",
}


class LinkInsightTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "arrows.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        storage.save_graph_overview(self.database, **SNAPSHOT, overview=OVERVIEW.model_dump_json())
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

        def reply(request, **_):
            self.prompts.append(json.loads(json.loads(request.data)["messages"][-1]["content"]))
            return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(INSIGHT)}}]}).encode())

        self.transport.side_effect = reply

    def get(self, kind, source, target):
        return self.client.get(f"/map/{kind}-insight", params={**SNAPSHOT, "source": source, "target": target})

    def test_graph_response_points_to_both_endpoints(self):
        data = self.client.get("/map/import-graph", params=SNAPSHOT).json()
        self.assertEqual(urlsplit(data["edge_insight_url"]).path, "/map/edge-insight")
        self.assertEqual(urlsplit(data["link_insight_url"]).path, "/map/link-insight")

    def test_arrow_between_files_is_explained_from_the_lines_of_code_and_cached(self):
        data = self.get("edge", "pkg/main.py", "pkg/errors.py").json()
        self.assertEqual(data["insight"]["purpose"], "Запуску нужна своя ошибка.")
        self.assertEqual([item["title"] for item in data["insight"]["items"]], ["AppError"])  # an invented name is dropped
        prompt = self.prompts[0]
        self.assertEqual(prompt["names"], ["AppError"])
        self.assertEqual(prompt["uses"], [{"owner": "run", "name": "AppError", "code": "raise AppError()"}])
        self.assertEqual(prompt["definitions"], [{"name": "AppError", "code": "class AppError(Exception):\n    pass"}])
        self.transport.reset_mock()
        self.assertEqual(self.get("edge", "pkg/main.py", "pkg/errors.py").json(), data)
        self.transport.assert_not_called()

    def test_arrow_between_blocks_is_explained_from_their_imports_and_cached(self):
        data = self.get("link", "Запуск", "Ошибки").json()
        self.assertEqual(data["insight"]["purpose"], "Запуску нужна своя ошибка.")
        self.assertEqual(self.prompts[0]["imports"], [{
            "source": "pkg/main.py", "source_name": "Запуск из консоли",
            "target": "pkg/errors.py", "target_name": "", "names": ["AppError"], "lines": ["raise AppError()"],
        }])
        self.transport.reset_mock()
        self.assertEqual(self.get("link", "Запуск", "Ошибки").json(), data)
        self.transport.assert_not_called()

    def test_regrouped_blocks_are_explained_again(self):
        def regroup(description, paths):
            regrouped = OVERVIEW.model_copy(update={"groups": [
                overview.FileGroup(name="Запуск", description="Принимает команды.", paths=["pkg/main.py"]),
                overview.FileGroup(name="Ошибки", description=description, paths=paths),
            ]})
            storage.save_graph_overview(self.database, **SNAPSHOT, overview=regrouped.model_dump_json())
            self.transport.reset_mock()
            self.get("link", "Запуск", "Ошибки")

        self.get("link", "Запуск", "Ошибки")
        # The added file has no part in the arrow: the model would be sent the very same request.
        regroup("Описывает ошибки.", ["pkg/errors.py", "pkg/extra.py"])
        self.transport.assert_not_called()
        regroup("Описывает ошибки и коды.", ["pkg/errors.py", "pkg/codes.py"])
        self.transport.assert_called_once()

    def test_arrow_that_does_not_exist_is_not_sent_to_the_model(self):
        self.assertEqual(self.get("edge", "pkg/errors.py", "pkg/main.py").status_code, 404)
        self.assertEqual(self.get("link", "Ошибки", "Запуск").status_code, 404)
        self.assertEqual(self.get("link", "Нет такого", "Запуск").status_code, 404)
        self.transport.assert_not_called()


if __name__ == "__main__":
    unittest.main()
