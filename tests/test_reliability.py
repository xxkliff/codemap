"""Сбои и совпадения, на которых программа раньше ошибалась."""
import subprocess
import time
import unittest
from http.client import IncompleteRead
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch

from fastapi.testclient import TestClient

from codemap import deepwiki, dependencies, execution, overview, qa, repository, search, storage
from codemap.app import create_app
from codemap.repository import SourceFile

SHA = "1" * 40
SNAPSHOT = {"repository": "fixture/demo", "sha": SHA}
CITATION = {"chunk_id": 1, "start_line": 1, "end_line": 1}


class BrokenAnswer:
    """The connection is lost in the middle of the answer."""
    headers = {}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False

    def read(self, *_):
        raise IncompleteRead(b"half")


class ApiTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.database = Path(folder.name) / "codemap.sqlite3"
        client = TestClient(create_app(self.database))
        self.client = client.__enter__()
        self.addCleanup(client.__exit__, None, None, None)
        storage.save_snapshot(self.database, "fixture/demo", SHA, [SourceFile("main.py", "def main():\n    pass\n")])
        for target, value in (("provider_problem", None), ("planning_enabled", True)):
            patcher = patch.object(qa, target, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_equal_requests_at_once_ask_the_model_once(self):
        calls = []

        def build(*_):
            calls.append(1)
            time.sleep(.3)
            return overview.GraphOverview(version=overview.OVERVIEW_VERSION, files=[], groups=[], reading_order=[])

        with patch.object(overview, "build_overview", side_effect=build):
            threads = [Thread(target=self.client.get, args=("/map/graph-overview",), kwargs={"params": SNAPSHOT}) for _ in range(3)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(len(calls), 1)

    def test_a_map_is_replaced_only_when_asked(self):
        names = iter(["первая", "вторая"])

        def answer(chunks):
            citation = {**CITATION, "chunk_id": chunks[0].id}
            return qa.ModelMap(groups=[{"name": next(names), "description": "d", "citations": [citation]}])

        def name(response):
            return response.json()["groups"][0]["name"]

        with patch.object(qa, "map_ollama", side_effect=answer):
            self.assertEqual(name(self.client.post("/map", json=SNAPSHOT)), "первая")
            self.assertEqual(name(self.client.post("/map", json=SNAPSHOT)), "первая")
            self.assertEqual(name(self.client.post("/map?fresh=true", json=SNAPSHOT)), "вторая")
        with patch.object(qa, "map_ollama", side_effect=qa.InvalidModelResponse):
            self.assertGreaterEqual(self.client.post("/map?fresh=true", json=SNAPSHOT).status_code, 400)
        self.assertEqual(name(self.client.get("/map", params=SNAPSHOT)), "вторая")  # a failure keeps the former map

    def test_names_of_other_sites_are_refused(self):
        for host in ("127.0.0.1:8000", "localhost:8000", "codemap.localhost", "[::1]:8000", "my-computer"):
            self.assertEqual(self.client.get("/", headers={"Host": host}).status_code, 200, host)
        for host in ("evil.example", "evil.example:8000", "localhost.evil.example", "127.0.0.1.evil.example"):
            self.assertEqual(self.client.get("/", headers={"Host": host}).status_code, 400, host)

    def test_search_by_meaning_asks_for_words_only_after_a_failure(self):
        query = {**SNAPSHOT, "query": "датакласс", "mode": "semantic"}
        plan = qa.ModelPlan(keywords=["dataclass"], paths=[])
        with patch.object(qa, "plan_search", return_value=plan) as asked:
            with patch.object(search, "semantic_search", return_value=[]):
                self.assertEqual(self.client.get("/search", params=query).json()["also_searched"], [])
            asked.assert_not_called()
            with patch.object(search, "semantic_search", side_effect=search.EmbeddingUnavailable("нет")):
                result = self.client.get("/search", params=query).json()
            self.assertEqual((result["fallback"], result["also_searched"]), (True, ["dataclass"]))


class LostConnectionTest(unittest.TestCase):
    def test_a_lost_connection_is_explained(self):
        with patch.object(qa, "urlopen", return_value=BrokenAnswer()), patch.object(deepwiki, "urlopen", return_value=BrokenAnswer()):
            with self.assertRaises(deepwiki.DeepWikiUnavailable):
                deepwiki.post("https://any.example", {}, 1)
            with self.assertRaises(qa.ModelUnavailable):
                qa.request_ollama(qa.ModelPlan, "s", {}, context_length=1024, output_length=100)


class ContentTest(unittest.TestCase):
    def test_deepwiki_keeps_comments_in_code(self):
        text, _ = deepwiki.clean("# Заголовок\n```python\n# comment\n```\n## Ещё\n```\n# open")
        self.assertEqual(text, "Заголовок\n```python\n# comment\n```\nЕщё\n```\n# open")

    def test_blocks_with_one_name_become_one(self):
        group = lambda *paths: {"name": "Ядро", "description": "d", "paths": list(paths)}
        result = overview.GraphOverview(files=[], groups=[group("a.py"), group("b.py")], reading_order=[])
        self.assertEqual([item.paths for item in result.groups], [["a.py", "b.py"]])

    def test_test_files_are_the_same_everywhere(self):
        for path in ("shop/tests.py", "test.py", "Tests/a.py", "pkg/test_a.py", "conftest.py"):
            self.assertTrue(overview.is_test(path), path)
        self.assertFalse(overview.is_test("contest/latest.py"))

    def test_the_line_shown_for_an_arrow_is_the_line_of_the_import_use(self):
        files = [SourceFile("a.py", "from b import f\n\f\ndef g():\n    return f()\n"), SourceFile("b.py", "def f(): pass\n")]
        groups = [overview.FileGroup(name=path, description="", paths=[path]) for path in ("a.py", "b.py")]
        whole = overview.GraphOverview(files=[], groups=groups, reading_order=[])
        with patch.object(qa, "explain_link") as asked:
            overview.describe_link(whole, *groups, dependencies.import_edges(files), {file.path: file for file in files})
        self.assertEqual(asked.call_args.args[2][0]["lines"], ["return f()"])

    def test_a_very_long_expression_does_not_stop_the_walk(self):
        text = "def f(): pass\ndef main():\n    x = f() + " + " + ".join("1" * 1500) + "\nif __name__ == '__main__':\n    main()\n"
        steps = execution.execution([SourceFile("main.py", text)], {}).steps
        self.assertEqual([step.name for step in steps], ["<запуск>", "main", "f"])

    def test_an_unreadable_file_does_not_stop_the_import(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "good.py").write_text("x = 1\n", "utf-8")
            (root / "bad.py").write_bytes(b"x = '\xff\xfe'\n")
            git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false"]
            for command in (["init", "-q"], ["add", "."], ["commit", "-qm", "x"]):
                subprocess.run([*git, *command], cwd=root, check=True, capture_output=True)
            with self.assertLogs("codemap.repository", "WARNING"):
                sources = repository.read_sources(root, repository.snapshot_sha(root))
        self.assertEqual([source.path for source in sources], ["good.py"])


if __name__ == "__main__":
    unittest.main()
