import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from starlette.datastructures import URL

from codemap import app as codemap_app
from codemap import qa, repository, search, storage


class DummyRequest:
    def url_for(self, name: str) -> URL:
        return URL("http://127.0.0.1:8002/")


def parse_sse(chunks: list[str]) -> list[tuple[str, dict]]:
    events = []
    for raw in "".join(chunks).split("\n\n"):
        if not raw.strip():
            continue
        lines = raw.split("\n")
        kind = lines[0].removeprefix("event: ")
        payload = json.loads(lines[1].removeprefix("data: "))
        events.append((kind, payload))
    return events


class QuestionStreamTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.db = Path(self.tmpdir.name) / "test.sqlite3"
        storage.initialize(self.db)
        self.repo = "pallets/itsdangerous"
        self.sha = "a" * 40
        storage.save_snapshot(
            self.db,
            self.repo,
            self.sha,
            [
                repository.SourceFile(
                    "src/itsdangerous/url_safe.py",
                    "class URLSafeSerializer:\n    def dumps(self, obj):\n        return str(obj)\n",
                ),
            ],
        )

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def _payload(self, question: str) -> codemap_app.QuestionRequest:
        return codemap_app.QuestionRequest(repository=self.repo, sha=self.sha, question=question)

    def test_empty_search_skips_model_and_reports_no_matches(self) -> None:
        with (
            patch.object(qa, "planning_enabled", return_value=False),
            patch.object(qa, "detailed_answers", return_value=False),
            patch.object(qa, "ask_ollama") as ask_mock,
            patch.object(
                search,
                "retrieve",
                return_value=search.Retrieval(hits=[], mode_used="text", fallback=True),
            ),
        ):
            events = parse_sse(list(codemap_app.question_stream(DummyRequest(), self._payload("несуществующий_символ"), self.db)))

        ask_mock.assert_not_called()
        done = next(data for kind, data in events if kind == "done")
        self.assertEqual(done["status"], "no_matches")
        self.assertIsNone(done["answer"])
        self.assertEqual(done["sources"], [])
        self.assertTrue(done["trace"]["steps"][0]["fallback"])
        self.assertIn("модель не вызывалась", done["trace"]["steps"][0]["detail"])

    def test_successful_stream_emits_real_steps_and_persists_trace(self) -> None:
        chunks = storage.all_search_chunks(self.db, self.repo, self.sha)
        fake_answer = qa.ModelAnswer(
            answer="`URLSafeSerializer` определён в `src/itsdangerous/url_safe.py`.",
            citations=[qa.ModelCitation(chunk_id=chunks[0].id, start_line=1, end_line=3)],
            off_topic=False,
        )
        with (
            patch.object(qa, "planning_enabled", return_value=False),
            patch.object(qa, "detailed_answers", return_value=False),
            patch.object(qa, "ask_ollama", return_value=fake_answer),
            patch.object(
                search,
                "retrieve",
                return_value=search.Retrieval(hits=chunks, mode_used="text", fallback=True),
            ),
        ):
            events = parse_sse(list(codemap_app.question_stream(DummyRequest(), self._payload("Где URLSafeSerializer?"), self.db)))

        step_ids = [data["step"]["id"] for kind, data in events if kind == "step"]
        self.assertIn("search", step_ids)
        self.assertIn("context", step_ids)
        self.assertIn("generating", step_ids)
        self.assertIn("verifying", step_ids)

        done = next(data for kind, data in events if kind == "done")
        self.assertEqual(done["status"], "ok")
        self.assertEqual(len(done["sources"]), 1)
        context_step = next(step for step in done["trace"]["steps"] if step["id"] == "context")
        self.assertEqual(context_step["items"][0]["path"], "src/itsdangerous/url_safe.py")

        saved = storage.question_history(self.db, self.repo, self.sha)
        self.assertEqual(len(saved), 1)
        self.assertIsNotNone(saved[0].trace)

    def test_model_unavailable_emits_structured_error_with_trace(self) -> None:
        chunks = storage.all_search_chunks(self.db, self.repo, self.sha)
        with (
            patch.object(qa, "planning_enabled", return_value=False),
            patch.object(qa, "detailed_answers", return_value=False),
            patch.object(qa, "ask_ollama", side_effect=qa.ModelUnavailable("Ollama не отвечает")),
            patch.object(
                search,
                "retrieve",
                return_value=search.Retrieval(hits=chunks, mode_used="text", fallback=False),
            ),
        ):
            events = parse_sse(list(codemap_app.question_stream(DummyRequest(), self._payload("Где URLSafeSerializer?"), self.db)))

        err = next(data for kind, data in events if kind == "error")
        self.assertEqual(err["code"], "model_unavailable")
        self.assertIn("Ollama не отвечает", err["message"])
        gen_step = next(step for step in err["trace"]["steps"] if step["id"] == "generating")
        self.assertEqual(gen_step["status"], "error")

    def test_explicit_path_line_reference_loads_exact_chunk_from_index(self) -> None:
        chunks = storage.all_search_chunks(self.db, self.repo, self.sha)
        fake_answer = qa.ModelAnswer(
            answer="`URLSafeSerializer` возвращает строковое представление.",
            citations=[qa.ModelCitation(chunk_id=chunks[0].id, start_line=1, end_line=3)],
            off_topic=False,
        )
        with (
            patch.object(qa, "planning_enabled", return_value=False),
            patch.object(qa, "detailed_answers", return_value=False),
            patch.object(qa, "ask_ollama", return_value=fake_answer) as ask_mock,
            patch.object(
                search,
                "retrieve",
                return_value=search.Retrieval(hits=[], mode_used="text", fallback=True),
            ),
        ):
            events = parse_sse(list(codemap_app.question_stream(
                DummyRequest(),
                self._payload("Объясни `URLSafeSerializer` (`src/itsdangerous/url_safe.py:1–3`)"),
                self.db,
            )))

        ask_mock.assert_called_once()
        done = next(data for kind, data in events if kind == "done")
        self.assertEqual(done["status"], "ok")
        self.assertEqual(done["sources"][0]["path"], "src/itsdangerous/url_safe.py")


if __name__ == "__main__":
    unittest.main()
