import os
import json
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient

from codemap import repository, storage
from codemap.app import create_app


REPOSITORY = "fixture/history-map"
SHA = "1" * 40
PATH = "src/Math #1.py"
FILES = [
    repository.SourceFile(
        PATH,
        "def add_one(number):\n    return number + 1\n\ndef report(number):\n    return add_one(number)\n",
    ),
]
IDENTITY = {"repository": REPOSITORY, "sha": SHA}
FIRST_QUESTION = "Что возвращает add_one?"
SECOND_QUESTION = "Что вызывает report?"


class RepositoryHistoryMapTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "local", "CODEMAP_PLANNING": "0", "CODEMAP_ANSWER_STYLE": "short"}))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "map.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        storage.save_snapshot(self.database, REPOSITORY, SHA, FILES)

    def post_question(self, question=FIRST_QUESTION):
        return self.client.post("/question", json={**IDENTITY, "question": question})

    def history(self, identity=IDENTITY):
        return self.client.get("/question/history", params=identity)

    def read_map(self, identity=IDENTITY):
        return self.client.get("/map", params=identity)

    def ollama_replies(self, reply):
        def response(request, *_args, **_kwargs):
            payload = json.loads(request.data)
            prompt = json.loads(payload["messages"][-1]["content"])
            return BytesIO(json.dumps({"message": {"content": json.dumps(reply(prompt))}}).encode())

        self.transport.side_effect = response

    def citation(self, prompt, start=1, end=2):
        chunk = next(chunk for chunk in prompt["chunks"] if chunk["path"] == PATH)
        self.assertLessEqual(chunk["start_line"], start)
        self.assertGreaterEqual(chunk["end_line"], end)
        return {"chunk_id": chunk["id"], "start_line": start, "end_line": end}

    def answer(self, prompt):
        self.assertEqual(set(prompt), {"question", "chunks"})
        if prompt["question"] == FIRST_QUESTION:
            return {"answer": "Возвращает number + 1.", "citations": [self.citation(prompt)]}
        self.assertEqual(prompt["question"], SECOND_QUESTION)
        return {"answer": "Вызывает add_one(number).", "citations": [self.citation(prompt, 4, 5)]}

    def map(self, prompt):
        self.assertEqual(set(prompt), {"chunks"})
        return {"groups": [{
            "name": "Преобразование числа",
            "description": "Функция add_one возвращает number + 1.",
            "citations": [self.citation(prompt)],
        }]}

    def test_history_retains_chronology_and_per_answer_sources_on_restart(self):
        self.ollama_replies(self.answer)
        first = self.post_question().json()
        second = self.post_question(SECOND_QUESTION).json()
        self.assertEqual(len(first["sources"]), 1)
        self.assertEqual(len(second["sources"]), 1)

        with TestClient(create_app(self.database), base_url="http://restarted") as restarted:
            response = restarted.get("/question/history", params=IDENTITY)
            self.assertEqual(response.status_code, 200)
            first_saved, second_saved = response.json()
            self.assertLess(first_saved["id"], second_saved["id"])
            self.assertEqual((first_saved["question"], second_saved["question"]), (FIRST_QUESTION, SECOND_QUESTION))
            for saved, original in [(first_saved, first), (second_saved, second)]:
                self.assertEqual(saved["answer"], original["answer"])
                (source,) = saved["sources"]
                self.assertEqual(source["github_url"], original["sources"][0]["github_url"])
                self.assertTrue(source["file_url"].startswith("http://restarted/"))
                file_response = restarted.get(source["file_url"])
                self.assertIn('id="cited-lines"', file_response.text)
                self.assertIn(source["github_url"], file_response.text)
            self.assertTrue(first_saved["sources"][0]["github_url"].endswith("/src/Math%20%231.py#L1-L2"))
            self.assertTrue(second_saved["sources"][0]["github_url"].endswith("/src/Math%20%231.py#L4-L5"))
        self.assertEqual(self.transport.call_count, 2)

    def test_read_and_write_isolation_by_repository_and_by_sha(self):
        self.ollama_replies(self.answer)
        self.assertEqual(self.post_question().status_code, 200)
        self.ollama_replies(self.map)
        empty_map = {"groups": []}
        self.assertEqual(self.read_map().json(), empty_map)
        generated = self.client.post("/map", json=IDENTITY)
        self.assertEqual(generated.status_code, 200)
        groups = generated.json()
        source, = groups["groups"][0]["sources"]
        self.assertTrue(source["github_url"].endswith("/src/Math%20%231.py#L1-L2"))

        for identity in [{"repository": "fixture/other", "sha": SHA}, {"repository": REPOSITORY, "sha": "2" * 40}]:
            storage.save_snapshot(self.database, **identity, files=FILES)
            self.assertEqual(self.read_map().status_code, 409)
            self.assertEqual(self.history().status_code, 409)
            self.assertEqual(self.post_question().status_code, 409)
            self.assertEqual(self.client.post("/map", json=IDENTITY).status_code, 409)
            self.assertEqual(self.read_map(identity).json(), empty_map)
            self.assertEqual(self.history(identity).json(), [])

        storage.save_snapshot(self.database, REPOSITORY, SHA, FILES)
        with TestClient(create_app(self.database)) as restarted:
            self.assertEqual(restarted.get("/map", params=IDENTITY).json(), groups)
            self.assertEqual(restarted.post("/map", json=IDENTITY).json(), groups)
            self.assertEqual(len(restarted.get("/question/history", params=IDENTITY).json()), 1)
        self.assertEqual(self.transport.call_count, 2)

    def test_temporary_question_failures_leave_prior_results_including_insufficient_data(self):
        self.ollama_replies(lambda _: {"answer": None, "citations": []})
        result = self.post_question().json()
        self.assertEqual((result["answer"], result["sources"], result["status"]), (None, [], "unverified"))
        saved = self.history().json()
        self.assertEqual(len(saved), 1)
        self.transport.side_effect = [URLError("offline"), BytesIO(b"not JSON"), BytesIO(b"not JSON")]
        self.assertEqual(self.post_question(SECOND_QUESTION).status_code, 503)
        self.assertEqual(self.post_question(SECOND_QUESTION).status_code, 502)
        self.assertEqual(self.history().json(), saved)

    def test_only_verified_citation_markers_are_removed_from_the_answer_and_history(self):
        cases = [
            ("Возвращает `number + 1` [{chunk_id}, 1-2].", "Возвращает `number + 1`."),
            ("Сначала читает число [{chunk_id}, 1-2] и затем прибавляет единицу.", "Сначала читает число и затем прибавляет единицу."),
            ("Пример `[{chunk_id}, 1-2]`.", None),
            ("Пример списка [{chunk_id}, 1, 2].", None),
            ("Возвращает number + 1 [{chunk_id}, 1-3].", None),
            ("Возвращает number + 1 [{other_id}, 1-2].", None),
        ]
        for template, cleaned in cases:
            with self.subTest(template=template):
                expected = cleaned

                def reply(prompt):
                    nonlocal expected
                    citation = self.citation(prompt)
                    chunk_id = citation["chunk_id"]
                    answer = template.format(chunk_id=chunk_id, other_id=chunk_id + 1)
                    if expected is None:
                        expected = answer
                    return {"answer": answer, "citations": [citation]}

                self.ollama_replies(reply)
                response = self.post_question()
                self.assertEqual(response.status_code, 200)
                saved = self.history().json()[-1]
                self.assertEqual(response.json()["answer"], expected)
                self.assertEqual(saved["answer"], response.json()["answer"])
                self.assertEqual(saved["sources"], response.json()["sources"])

    def test_map_rejects_unknown_and_out_of_range_citations_without_saving_partial_results(self):
        for change in [{"chunk_id": 10_000}, {"end_line": 6}]:
            with self.subTest(change=change):
                def invalid_map(prompt):
                    result = self.map(prompt)
                    citations = result["groups"][0]["citations"]
                    citations.append({**citations[0], **change})
                    return result

                self.ollama_replies(invalid_map)
                self.assertEqual(self.client.post("/map", json=IDENTITY).status_code, 502)
                self.assertEqual(self.read_map().json(), {"groups": []})

    def test_map_save_rechecks_identity_after_generation_and_rolls_back_on_sqlite_error(self):
        def replaced_snapshot(prompt):
            storage.save_snapshot(self.database, REPOSITORY, "2" * 40, FILES)
            return self.map(prompt)

        self.ollama_replies(replaced_snapshot)
        self.assertEqual(self.client.post("/map", json=IDENTITY).status_code, 409)
        storage.save_snapshot(self.database, REPOSITORY, SHA, FILES)
        self.assertEqual(self.read_map().json(), {"groups": []})

        self.ollama_replies(self.map)
        with closing(storage.connect(self.database)) as connection, connection:
            connection.execute("""
                CREATE TRIGGER reject_map BEFORE INSERT ON repository_map
                BEGIN SELECT RAISE(ABORT, 'test write failure'); END
                """)
        self.assertEqual(self.client.post("/map", json=IDENTITY).status_code, 503)
        self.assertEqual(self.read_map().json(), {"groups": []})

    def test_invalid_query_sha_has_a_validation_error(self):
        response = self.history({**IDENTITY, "sha": "main"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"][0]["loc"], ["query", "sha"])
        self.transport.assert_not_called()
