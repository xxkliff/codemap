import os
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from codemap import qa, repository, storage
from codemap.app import create_app


class QuestionStreamTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "local", "CODEMAP_PLANNING": "0", "CODEMAP_ANSWER_STYLE": "short"}))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "stream.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        self.snapshot = {"repository": "fixture/stream", "sha": "a" * 40}
        storage.save_snapshot(self.database, **self.snapshot, files=[repository.SourceFile("example.py", "valid = True\n")])

    def stream(self):
        response = self.client.post("/question/stream", json={**self.snapshot, "question": "valid"})
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/event-stream", response.headers["content-type"])
        return [
            (name.removeprefix("event: "), json.loads(body.removeprefix("data: ")))
            for name, body in (frame.split("\n") for frame in response.text.strip().split("\n\n"))
        ]

    def test_stream_reports_stages_and_persists_only_verified_answer(self):
        def answer(_question, chunks):
            return qa.ModelAnswer(answer="Проверенный ответ", citations=[qa.ModelCitation(
                chunk_id=chunks[0].id, start_line=1, end_line=1,
            )])

        with patch("codemap.qa.ask_ollama", side_effect=answer):
            events = self.stream()
        self.assertEqual(events[:-1], [
            ("stage", {"stage": "searching"}), ("stage", {"stage": "generating"}),
            ("stage", {"stage": "verifying"}),
        ])
        event, result = events[-1]
        self.assertEqual((event, result["answer"]), ("done", "Проверенный ответ"))
        self.assertIn(f'/blob/{self.snapshot["sha"]}/example.py#L1', result["sources"][0]["github_url"])
        history = self.client.get("/question/history", params=self.snapshot).json()
        self.assertEqual([entry["answer"] for entry in history], ["Проверенный ответ"])

    def test_unverified_answer_is_never_streamed(self):
        unverified = qa.ModelAnswer(answer="Неподтверждённый текст", citations=[qa.ModelCitation(
            chunk_id=999, start_line=1, end_line=1,
        )])
        with patch("codemap.qa.ask_ollama", return_value=unverified):
            events = self.stream()
        self.assertEqual(events[-1], ("done", {"answer": None, "sources": []}))
        self.assertNotIn(unverified.answer, str(events))

    def test_model_error_is_streamed_without_adding_history(self):
        with patch("codemap.qa.ask_ollama", side_effect=qa.ModelUnavailable):
            events = self.stream()
        self.assertEqual(events[-1][0], "error")
        self.assertIn("Модель недоступна", events[-1][1]["message"])
        self.assertEqual(self.client.get("/question/history", params=self.snapshot).json(), [])
