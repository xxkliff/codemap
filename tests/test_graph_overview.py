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

SNAPSHOT = {"repository": "fixture/overview", "sha": "5" * 40}
FILES = [
    repository.SourceFile("pkg/__main__.py", '"""Запуск."""\nfrom pkg.analysis import run\nfrom pkg.report import show\n'),
    repository.SourceFile("pkg/analysis.py", "from pkg.errors import AppError\n\n\ndef run():\n    raise AppError()\n"),
    repository.SourceFile("pkg/report.py", "from pkg.errors import AppError\n\n\ndef show():\n    return AppError\n"),
    repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    pass\n"),
    repository.SourceFile("tests/test_analysis.py", "from pkg.analysis import run\n"),
]
# The model numbers files in the order of their paths without tests: __main__, analysis, errors, report.
OVERVIEW = {
    "files": [
        {"i": 0, "name": "Запуск из консоли", "role": "entry"},
        {"i": 1, "name": "Анализ данных", "role": "core"},
        {"i": 2, "name": "Ошибки программы", "role": "errors"},
        {"i": 3, "name": "Отчёт", "role": "output"},
        {"i": 3, "name": "Повтор", "role": "core"},
        {"i": 40, "name": "Выдуманный файл", "role": "core"},
    ],
    "groups": [
        {"name": "Запуск", "description": "Начало работы.", "files": [0, 40]},
        {"name": "Работа", "description": "Считает и сообщает.", "files": [1, 3, 0]},
    ],
    "reading_order": [0, 1, 40, 1],
}


def completion(result):
    return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode())


class GraphOverviewTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "overview.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

        def reply(request, **_):
            self.prompts.append(json.loads(json.loads(request.data)["messages"][-1]["content"]))
            return completion(OVERVIEW)

        self.transport.side_effect = reply

    def get(self):
        return self.client.get("/map/graph-overview", params=SNAPSHOT)

    def test_graph_response_points_to_the_overview_endpoint_for_this_snapshot(self):
        url = self.client.get("/map/import-graph", params=SNAPSHOT).json()["overview_url"]
        parts = urlsplit(url)
        self.assertEqual(parts.path, "/map/graph-overview")
        self.assertEqual(parse_qs(parts.query), {"repository": [SNAPSHOT["repository"]], "sha": [SNAPSHOT["sha"]]})

    def test_model_sees_code_without_tests_and_answer_is_checked_against_real_files(self):
        data = self.get().json()
        self.assertTrue(data["available"])
        self.assertEqual(self.prompts[0]["files"].split("\n"), [
            "i | file | imports | imported_by | links | symbols | doc",
            "pkg/:",
            "0 | __main__.py | 2 | 0 | 1, 3 | - | Запуск.",
            "1 | analysis.py | 1 | 2 | 2 | run | -",  # a test imports it too
            "2 | errors.py | 0 | 2 | - | AppError | -",
            "3 | report.py | 1 | 1 | 2 | show | -",
        ])

        overview = data["overview"]
        roles = {item["path"]: item["role"] for item in overview["files"]}
        # errors.py is imported by everybody, yet the model called it errors, not the foundation; a repeated or invented number is dropped
        self.assertEqual(roles, {
            "pkg/__main__.py": "entry", "pkg/analysis.py": "core", "pkg/errors.py": "errors", "pkg/report.py": "output",
        })
        groups = {group["name"]: group["paths"] for group in overview["groups"]}
        self.assertEqual(groups["Запуск"], ["pkg/__main__.py"])
        # a file the model forgot to place joins the block it is linked with; tests get a group of their own
        self.assertEqual(groups["Работа"], ["pkg/analysis.py", "pkg/report.py", "pkg/errors.py"])
        self.assertNotIn("Остальные файлы", groups)
        self.assertEqual(groups["Тесты"], ["tests/test_analysis.py"])
        self.assertEqual(overview["reading_order"], ["pkg/__main__.py", "pkg/analysis.py"])

    def test_a_commit_that_keeps_the_graph_does_not_ask_again_but_a_refused_answer_is_not_remembered(self):
        self.transport.side_effect = lambda *_, **__: completion({**OVERVIEW, "groups": [{"name": "Нет", "description": "", "files": [40]}]})
        self.assertEqual(self.get().status_code, 502)
        self.transport.side_effect = lambda *_, **__: completion(OVERVIEW)
        first = self.get().json()
        self.assertTrue(first["available"])

        files = [*FILES[:3], repository.SourceFile("pkg/errors.py", "class AppError(Exception):\n    code = 1\n"), FILES[4]]
        sha = "6" * 40
        storage.save_snapshot(self.database, SNAPSHOT["repository"], sha, files)
        self.transport.reset_mock()
        again = self.client.get("/map/graph-overview", params={**SNAPSHOT, "sha": sha}).json()
        self.assertEqual(again, first)
        self.transport.assert_not_called()

    def test_large_project_gets_a_longer_answer_and_files_beyond_the_limit_join_the_blocks(self):
        sha = "7" * 40
        files = [repository.SourceFile(f"pkg/m{number:03}.py", "X = 1\n") for number in range(170)]
        files.append(repository.SourceFile("scripts/lonely.py", "X = 1\n"))
        storage.save_snapshot(self.database, "fixture/large", sha, files)
        answer = {"files": [], "reading_order": [], "groups": [{"name": "Ядро", "description": "Всё.", "files": [0, 1]}]}
        payloads = []

        def reply(request, **options):
            payloads.append((json.loads(request.data), options))
            return completion(answer)

        self.transport.side_effect = reply
        data = self.client.get("/map/graph-overview", params={"repository": "fixture/large", "sha": sha}).json()
        payload, options = payloads[0]
        self.assertEqual(payload["max_tokens"], 7750)
        self.assertEqual(options["timeout"], 300)
        groups = {group["name"]: group["paths"] for group in data["overview"]["groups"]}
        self.assertEqual(len(groups["Ядро"]), 170)  # also the files the model never saw: they share the folder
        self.assertEqual(groups["Остальные файлы"], ["scripts/lonely.py"])  # nothing says where it belongs

    def test_a_block_that_is_too_large_is_split_by_folder(self):
        sha = "8" * 40
        folders = {"pkg/core": 25, "pkg/compat": 12, "pkg/extra": 2}
        files = [repository.SourceFile(f"{folder}/m{number}.py", "X = 1\n")
                 for folder, count in folders.items() for number in range(count)]
        storage.save_snapshot(self.database, "fixture/split", sha, files)
        answer = {"files": [], "reading_order": [], "groups": [{"name": "Всё", "description": "Всё.", "files": list(range(39))}]}
        self.transport.side_effect = lambda *_, **__: completion(answer)
        data = self.client.get("/map/graph-overview", params={"repository": "fixture/split", "sha": sha}).json()
        sizes = {group["name"]: len(group["paths"]) for group in data["overview"]["groups"]}
        self.assertEqual(sizes, {"Всё": 2, "Всё · compat": 12, "Всё · core": 25})

    def test_graph_carries_the_saved_reading_so_it_is_drawn_complete_at_once(self):
        graph = self.client.get("/map/import-graph", params=SNAPSHOT).json()
        self.assertIsNone(graph["overview"])  # nothing is saved yet and the graph request never calls the model
        self.transport.assert_not_called()
        self.get()
        self.transport.reset_mock()
        graph = self.client.get("/map/import-graph", params=SNAPSHOT).json()
        self.assertEqual(graph["overview"]["files"][0]["name"], "Запуск из консоли")
        self.transport.assert_not_called()

    def test_a_reading_of_an_older_version_is_made_again_and_kept_when_the_ai_does_not_answer(self):
        old = {"files": [], "groups": [{"name": "Старый", "description": "Старое.", "paths": []}], "reading_order": []}
        storage.save_graph_overview(self.database, **SNAPSHOT, overview=json.dumps(old))
        self.assertIsNone(self.client.get("/map/import-graph", params=SNAPSHOT).json()["overview"])
        self.transport.side_effect = OSError("offline")
        self.assertEqual(self.get().json()["overview"]["groups"][0]["name"], "Старый")
        self.transport.side_effect = lambda *_, **__: completion(OVERVIEW)
        self.assertEqual(self.get().json()["overview"]["groups"][0]["name"], "Запуск")
        self.transport.reset_mock()
        self.assertEqual(self.get().json()["overview"]["groups"][0]["name"], "Запуск")
        self.transport.assert_not_called()

    def test_workspace_gives_the_address_the_page_waits_on_before_it_opens_a_project(self):
        urls = self.client.get("/workspace", params=SNAPSHOT, headers={"Accept": "application/json"})
        self.assertEqual(urls.status_code, 200)
        self.assertTrue(urls.json()["urls"]["overview"].endswith("/map/graph-overview"))

    def test_second_request_comes_from_the_cache_without_calling_the_model(self):
        self.get()
        self.transport.reset_mock()
        again = self.get().json()
        self.assertEqual(again["overview"]["files"][0]["name"], "Запуск из консоли")
        self.transport.assert_not_called()

    def test_without_a_key_nothing_is_sent_and_the_reason_is_explained(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud"}):
            data = self.get().json()
        self.assertFalse(data["available"])
        self.assertIn("ключ", data["reason"])
        self.transport.assert_not_called()

    def test_malformed_model_reply_is_a_clear_error_and_is_not_cached(self):
        self.transport.side_effect = lambda *_, **__: completion({"files": []})
        self.assertEqual(self.get().status_code, 502)
        self.transport.side_effect = lambda *_, **__: completion(OVERVIEW)
        self.assertEqual(self.get().status_code, 200)

    def test_changed_snapshot_is_reported(self):
        storage.save_snapshot(self.database, SNAPSHOT["repository"], "6" * 40, FILES)
        self.assertEqual(self.get().status_code, 409)


if __name__ == "__main__":
    unittest.main()
