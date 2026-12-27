import json
import os
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from codemap import dependencies, qa, repository, storage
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

    def test_a_large_file_is_described_whole_within_the_same_limit(self):
        filler = "".join(f"def early_{n}():\n    return {n}\n\n\n" for n in range(400))
        text = filler + (
            "class Late:\n    \"\"\"Собирает отчёт.\"\"\"\n\n    def build(self):\n        pass\n\n\n"
            "async def finish(path: str, *, force: bool = False, **rest):\n    return save(Late().build())\n"
        )
        code, rest = dependencies.fit_source(text, 12000)
        self.assertLessEqual(len(code) + len(rest), 12000)
        self.assertTrue(text.startswith(code + "\n"))

        text = "X = 1  # " + "x" * 50 + "\n" + "Y = 1\n" * 3000 + text[len(filler):]
        code, rest = dependencies.fit_source(text, 12000)
        self.assertLessEqual(len(code) + len(rest), 12000)
        self.assertGreater(len(code), 11000)  # a short outline leaves the room to the code
        self.assertEqual([line.partition(": ")[2] for line in rest.split("\n")], [
            "class Late — Собирает отчёт.; методы: build", "def finish(path, force, **rest); вызывает: save, build, Late",
        ])
        newer = {**SNAPSHOT, "sha": "4" * 40}
        storage.save_snapshot(self.database, **newer, files=[repository.SourceFile("pkg/errors.py", text)])
        self.client.get("/map/file-insight", params={**newer, "path": "pkg/errors.py"})
        self.assertEqual((self.prompts[0]["code"], self.prompts[0]["rest"]), (code, rest))

    def test_a_file_that_fits_is_sent_as_it_is_and_broken_code_is_only_cut(self):
        self.assertEqual(dependencies.fit_source("x = 1\n", 12000), ("x = 1\n", ""))
        self.assertEqual(dependencies.fit_source("def (:\n" * 10, 20), (("def (:\n" * 10)[:20], ""))
        self.get()
        self.assertNotIn("rest", self.prompts[0])

    def test_methods_below_the_cut_of_a_visible_class_are_listed(self):
        text = "class Big:\n" + "".join(f"    def m{n}(self):\n        return {n}\n" for n in range(100))
        code, rest = dependencies.fit_source(text, 1500)
        shown = code.count("def ")
        self.assertTrue(rest.startswith(f"1: class Big; методы: m{shown}, "))

    def test_after_a_commit_only_changed_files_are_explained_again(self):
        self.get()
        self.get("pkg/main.py")
        self.assertEqual(len(self.prompts), 2)
        newer = {**SNAPSHOT, "sha": "4" * 40}
        changed = repository.SourceFile("pkg/main.py", FILES[1].text + "\n\nrun()\n")
        storage.save_snapshot(self.database, **newer, files=[FILES[0], changed])

        same = self.client.get("/map/file-insight", params={**newer, "path": "pkg/errors.py"}).json()
        self.assertEqual(same["insight"]["title"], "Ошибки программы")
        self.assertEqual(len(self.prompts), 2)
        self.client.get("/map/file-insight", params={**newer, "path": "pkg/main.py"})
        self.assertEqual(len(self.prompts), 3)

    def test_asking_again_replaces_the_answer_here_and_for_later_commits(self):
        self.get()
        url, params = "/map/file-insight", {**SNAPSHOT, "path": "pkg/errors.py"}
        with patch("codemap.qa.ask_provider", side_effect=qa.InvalidModelResponse):
            self.assertEqual(self.client.post(url, params=params).status_code, 502)
        self.assertEqual(self.get().json()["insight"]["title"], "Ошибки программы")

        better = qa.ModelInsight.model_validate({**INSIGHT, "title": "Новое название"})
        with patch("codemap.qa.ask_provider", return_value=better):
            self.assertEqual(self.client.post(url, params=params).json()["insight"]["title"], "Новое название")
        newer = {**SNAPSHOT, "sha": "4" * 40}
        storage.save_snapshot(self.database, **newer, files=FILES)
        later = self.client.get(url, params={**newer, "path": "pkg/errors.py"}).json()
        self.assertEqual(later["insight"]["title"], "Новое название")
        self.assertEqual(len(self.prompts), 1)

    def test_same_requests_at_once_ask_the_model_once(self):
        def slow(*args, **kwargs):
            time.sleep(.3)
            return qa.ModelInsight.model_validate(INSIGHT)

        with patch("codemap.qa.ask_provider", side_effect=slow) as ask, ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(self.get, ["pkg/errors.py"] * 3 + ["pkg/main.py"]))
        self.assertEqual([reply.status_code for reply in replies], [200] * 4)
        self.assertEqual(ask.call_count, 2)

    def test_answers_leave_with_the_last_commit_of_a_repository_and_old_ones_are_dropped(self):
        def rows(table):
            with closing(storage.connect(self.database)) as connection:
                return connection.execute(f"SELECT count(*) FROM {table}").fetchone()[0]

        self.get()
        newer, other = {**SNAPSHOT, "sha": "4" * 40}, {"repository": "fixture/other", "sha": "5" * 40}
        storage.save_snapshot(self.database, **newer, files=FILES)
        storage.delete_archived_snapshot(self.database, **SNAPSHOT)
        self.assertEqual((rows("file_insight"), rows("model_answer")), (0, 1))
        storage.save_snapshot(self.database, **other, files=FILES)
        storage.delete_archived_snapshot(self.database, **newer)
        self.assertEqual(rows("model_answer"), 0)

        with patch("codemap.storage.MODEL_ANSWER_LIMIT", 2):
            for number in range(4):
                storage.save_model_answers(self.database, "fixture/other", {str(number): "{}"})
        self.assertEqual([storage.saved_model_answer(self.database, str(number)) for number in range(4)], [None, None, "{}", "{}"])

    def test_answers_saved_before_the_repository_was_kept_survive_the_update(self):
        with closing(storage.connect(self.database)) as connection, connection:
            connection.execute("DROP TABLE model_answer")
            connection.execute("CREATE TABLE model_answer (request_hash TEXT PRIMARY KEY, answer TEXT NOT NULL)")
            connection.execute("INSERT INTO model_answer VALUES ('old', '{}')")
        storage.initialize(self.database)
        self.assertEqual(storage.saved_model_answer(self.database, "old"), "{}")

    def test_another_model_is_asked_even_if_the_file_did_not_change(self):
        self.get()
        newer = {**SNAPSHOT, "sha": "4" * 40}
        storage.save_snapshot(self.database, **newer, files=FILES)
        with patch.dict(os.environ, {"CODEMAP_LLM_MODEL": "another-model"}):
            self.client.get("/map/file-insight", params={**newer, "path": "pkg/errors.py"})
        self.assertEqual(len(self.prompts), 2)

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

    def test_extra_parts_are_dropped_without_asking_again(self):
        parts = [{"name": "AppError", "summary": f"Часть {n}."} for n in range(10)]
        self.transport.side_effect = lambda *_, **__: completion({**INSIGHT, "parts": parts})
        self.assertEqual(len(self.get().json()["insight"]["parts"]), 8)
        self.transport.assert_called_once()

    def test_malformed_model_reply_is_a_clear_error_and_is_not_cached(self):
        self.transport.side_effect = lambda *_, **__: completion({"title": "только заголовок"})
        self.assertEqual(self.get().status_code, 502)
        self.transport.side_effect = lambda *_, **__: completion(INSIGHT)
        self.assertEqual(self.get().status_code, 200)


if __name__ == "__main__":
    unittest.main()
