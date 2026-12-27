import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from codemap import qa, repository, storage
from codemap.app import create_app, merge_overlaps, verified_sources

SNAPSHOT = {"repository": "fixture/detailed", "sha": "5" * 40}
FILES = [
    repository.SourceFile("pkg/__init__.py", ""),
    repository.SourceFile(
        "pkg/main.py",
        "from pkg.parsers import parse_file\n\n\ndef main(path):\n    rows = parse_file(path)\n    return rows\n",
    ),
    repository.SourceFile("pkg/parsers.py", "def parse_file(path):\n    return open(path).read()\n"),
]


def completion(result):
    return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode())


class DetailedAnswersTest(unittest.TestCase):
    def setUp(self):
        self.env = self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "", "CODEMAP_ANSWER_STYLE": "",
        }))
        database = Path(self.enterContext(TemporaryDirectory())) / "detailed.sqlite3"
        self.client = self.enterContext(TestClient(create_app(database)))
        storage.save_snapshot(database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.system, self.plans, self.answers = [], [], []
        self.plan = {"keywords": [], "paths": ["pkg/main.py"]}

        def reply(request, **_):
            body = json.loads(request.data)
            prompt = json.loads(body["messages"][-1]["content"])
            if "files" in prompt:
                self.plans.append(prompt)
                return completion(self.plan)
            self.system.append(body["messages"][0]["content"])
            self.answers.append(prompt)
            chunk = prompt["chunks"][0]
            return completion({
                "answer": "Прямой ответ.\n1. main вызывает parse_file.",
                "citations": [{"chunk_id": chunk["id"], "start_line": chunk["start_line"], "end_line": chunk["end_line"] + 50}],
            })

        self.transport.side_effect = reply

    def ask(self, text):
        return self.client.post("/question", json={**SNAPSHOT, "question": text})

    def test_answer_uses_the_detailed_prompt_and_keeps_multiline_text(self):
        result = self.ask("В какой последовательности работает программа?").json()
        self.assertIn("пронумерованных шагов", self.system[0])
        self.assertIn("\n1. main вызывает parse_file.", result["answer"])

    def test_links_and_neighbor_files_are_given_to_the_model(self):
        self.ask("В какой последовательности работает программа?")
        prompt = self.answers[0]
        paths = {chunk["path"] for chunk in prompt["chunks"]}
        self.assertEqual(paths, {"pkg/main.py", "pkg/parsers.py"})
        self.assertEqual(prompt["links"], [{
            "from": "pkg/main.py", "to": "pkg/parsers.py", "names": ["parse_file"], "calls": ["main → parse_file (стр. 5)"],
        }])

    def test_follow_up_gets_the_previous_dialogue_and_the_planner_sees_the_previous_question(self):
        self.ask("В какой последовательности работает программа?")
        self.assertEqual(self.answers[0]["history"], [])
        self.ask("а дальше?")
        self.assertEqual(self.answers[1]["history"][0]["question"], "В какой последовательности работает программа?")
        self.assertIn("Прямой ответ", self.answers[1]["history"][0]["answer"])
        self.assertEqual(self.plans[1]["previous_question"], "В какой последовательности работает программа?")
        self.assertNotIn("previous_question", self.plans[0])

    def test_citation_slightly_past_the_fragment_is_trimmed_not_rejected(self):
        result = self.ask("Что делает main?").json()
        self.assertIsNotNone(result["answer"])
        self.assertTrue(result["sources"])

    def test_extra_citations_are_all_checked_and_leave_no_marks(self):
        chunk = storage.SearchChunk(7, "pkg/main.py", 1, 20, "x")
        good = [{"chunk_id": 7, "start_line": line, "end_line": line} for line in range(1, 11)]
        text = "Ответ" + "".join(f" [7, {line}-{line}]" for line in range(1, 11)) + "."
        answer = qa.ModelAnswer.model_validate({"answer": text, "citations": good})
        self.assertEqual(len(verified_sources(answer.citations, {7: chunk})), 10)
        self.assertEqual(qa.answer_text(answer.answer, answer.citations), "Ответ.")
        wrong = qa.ModelAnswer.model_validate({"answer": text, "citations": [*good, {"chunk_id": 8, "start_line": 1, "end_line": 1}]})
        self.assertEqual(verified_sources(wrong.citations, {7: chunk}), [])

    def test_extra_items_of_other_answers_are_dropped(self):
        for model, example, name, limit in (
            (qa.ModelBlockInsight, qa.BLOCK_EXAMPLE, "tasks", 5), (qa.ModelLinkInsight, qa.EDGE_EXAMPLE, "items", 6),
            (qa.ModelRoutePlan, qa.ROUTE_PLAN_EXAMPLE, "steps", 12), (qa.ModelRouteText, qa.ROUTE_TEXT_EXAMPLE, "takeaways", 5),
            (qa.ModelGraphOverview, qa.GRAPH_EXAMPLE, "reading_order", 12),
        ):
            with self.subTest(model.__name__):
                result = model.model_validate({**example, name: example[name][:1] * 20})
                self.assertEqual(len(getattr(result, name)), limit)
                with self.assertRaises(ValueError):
                    model.model_validate({**example, name: "не список"})

    def test_short_style_returns_to_the_old_prompt_without_history_or_links(self):
        with patch.dict(os.environ, {"CODEMAP_ANSWER_STYLE": "short"}):
            self.ask("Что делает main?")
        self.assertNotIn("пронумерованных шагов", self.system[0])
        self.assertNotIn("history", self.answers[0])
        self.assertNotIn("links", self.answers[0])

    def test_code_is_sent_as_numbered_lines(self):
        self.ask("Что делает main?")
        parsers = next(chunk for chunk in self.answers[0]["chunks"] if chunk["path"] == "pkg/parsers.py")
        self.assertEqual(parsers["lines"], "1: def parse_file(path):\n2:     return open(path).read()")

    def test_overlapping_windows_become_one_fragment_and_a_citation_across_them_is_accepted(self):
        def window(id, path, start, end):
            return storage.SearchChunk(id, path, start, end, "\n".join(f"{path} {n}" for n in range(start, end + 1)))

        merged = merge_overlaps([
            window(3, "a.py", 25, 60), window(9, "b.py", 1, 5), window(2, "a.py", 1, 36), window(4, "a.py", 61, 70),
            window(5, "a.py", 30, 40),
        ])
        self.assertEqual(merged, [window(3, "a.py", 1, 60), window(9, "b.py", 1, 5), window(4, "a.py", 61, 70)])
        across = qa.ModelCitation(chunk_id=3, start_line=20, end_line=50)
        self.assertEqual(len(verified_sources([across], {chunk.id: chunk for chunk in merged})), 1)

    def test_schema_loses_generated_titles_but_keeps_fields_named_title(self):
        schema = qa.compact_schema(qa.ModelInsight)
        self.assertIn("title", schema["properties"])
        self.assertIn("title", schema["required"])
        self.assertNotIn("title", schema)
        self.assertNotIn("title", schema["properties"]["title"])

    def test_repair_trims_partial_overlap_but_never_accepts_foreign_lines(self):
        chunk = storage.SearchChunk(1, "a.py", 10, 20, "x")
        by_id = {1: chunk}
        partial = qa.ModelCitation(chunk_id=1, start_line=18, end_line=40)
        outside = qa.ModelCitation(chunk_id=1, start_line=30, end_line=40)
        unknown = qa.ModelCitation(chunk_id=9, start_line=10, end_line=12)
        self.assertEqual(verified_sources([partial], by_id), [])
        self.assertEqual([(s.start_line, s.end_line) for s in verified_sources([partial], by_id, repair=True)], [(18, 20)])
        self.assertEqual(verified_sources([outside], by_id, repair=True), [])
        self.assertEqual(verified_sources([unknown], by_id, repair=True), [])


if __name__ == "__main__":
    unittest.main()
