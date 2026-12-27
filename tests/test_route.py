import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from codemap import repository, route, storage
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/route", "sha": "0" * 40}
FILES = [
    repository.SourceFile("README.md", "# Счётчик\nСчитает слова в файле.\n"),
    repository.SourceFile("pkg/__main__.py", "from pkg.reader import Reader\n\n\ndef main():\n    print(Reader().count('a.txt'))\n\n\nif __name__ == '__main__':\n    main()\n"),
    repository.SourceFile("pkg/reader.py", "class Reader:\n    def count(self, path):\n        return len(open(path).read().split())\n"),
    repository.SourceFile("tests/test_reader.py", "def test_count():\n    pass\n"),
]


def plan(*steps):
    return {
        "summary": "Считает слова.", "title": "Как считаются слова", "question": "Что происходит при запуске?",
        "example": "python -m pkg",
        "steps": [{"file": file, "symbol": symbol, "phase": "Запуск", "title": f"Шаг {symbol or file}"} for file, symbol in steps],
    }


def narration(count):
    return {
        "steps": [{"n": n, "runs": True, "text": f"Объяснение {n}.", "look": "на вызов", "lines": [{"start": 1, "end": 500}],
                   "file_role": "Чтение", "next": "дальше"} for n in range(1, count + 1)],
        "takeaways": ["Всё начинается в main."],
        "quiz": {"question": "Кто считает?", "answers": [
            {"text": "Reader", "reply": "Верно."}, {"text": "main", "reply": "Нет."}, {"text": "print", "reply": "Нет."},
        ], "correct": 0},
    }


class RouteTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "route.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []
        self.replies = []

        def reply(request, **_):
            self.prompts.append(json.loads(json.loads(request.data)["messages"][-1]["content"]))
            return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(self.replies.pop(0))}}]}).encode())

        self.transport.side_effect = reply

    def answer(self):
        # Files of the plan are numbered in path order, tests left out: 0 is __main__, 1 is reader.
        self.replies += [plan((0, "main"), (1, "Reader"), (1, "Reader.count"), (1, "Reader.missing_too"), (7, "main")), narration(3)]

    def test_workspace_points_to_the_route(self):
        url = self.client.get("/workspace").json()["urls"]["route"]
        self.assertEqual(urlsplit(url).path, "/map/route")

    def test_the_route_takes_code_and_links_from_the_snapshot(self):
        self.answer()
        data = self.client.get("/map/route", params=SNAPSHOT).json()["route"]

        first, second = self.prompts
        self.assertEqual(first["readme"], "# Счётчик\nСчитает слова в файле.\n")
        self.assertEqual(first["files"].split("\n"), [
            "i | file | symbols | doc", "pkg/:", "0 | __main__.py | main 2 | -", "1 | reader.py | Reader 3: count 2 | -",
        ])
        self.assertEqual(first["run"].split("\n")[:3], ["depth | file | name", "0 | 0 | <запуск>", "1 | 0 | main"])
        self.assertIn("2:     def count(self, path):", second["steps"][2]["code"])

        # Reader.missing_too is not in the code and falls back to the class, already a step; file 7 does not exist.
        self.assertEqual([step["symbol"] for step in data["steps"]], ["main", "Reader", "Reader.count"])
        step = data["steps"][2]
        self.assertEqual((step["start"], step["end"]), (2, 3))
        self.assertEqual(step["lines"], ["    def count(self, path):", "        return len(open(path).read().split())"])
        self.assertEqual(step["highlight"], [[2, 3]])
        self.assertEqual(step["users"], ["pkg/__main__.py"])
        self.assertEqual(data["steps"][0]["takes"], ["pkg/reader.py"])
        query = parse_qs(urlsplit(step["url"]).query)
        self.assertEqual((query["file"], query["start_line"], query["end_line"]), (["pkg/reader.py"], ["2"], ["3"]))
        right = data["quiz"]["answers"][data["quiz"]["correct"]]
        self.assertEqual(right["text"], "Reader")

    def test_a_step_that_does_not_run_is_dropped(self):
        files = [*FILES, repository.SourceFile("pkg/unused.py", "def spare():\n    pass\n")]
        storage.save_snapshot(self.database, "fixture/route", "1" * 40, files)
        told = narration(4)
        told["steps"][2]["runs"] = False
        self.replies += [plan((0, "main"), (1, "Reader"), (2, "spare"), (1, "Reader.count")), told]
        data = self.client.get("/map/route", params={"repository": "fixture/route", "sha": "1" * 40}).json()["route"]
        self.assertEqual([step["symbol"] for step in data["steps"]], ["main", "Reader", "Reader.count"])
        self.assertEqual([step["next"] for step in data["steps"]], ["дальше", "", ""])

    def test_the_route_is_composed_once_until_asked_again(self):
        self.answer()
        first = self.client.get("/map/route", params=SNAPSHOT).json()
        self.assertEqual(self.client.get("/map/route", params=SNAPSHOT).json(), first)
        self.assertEqual(len(self.prompts), 2)
        self.answer()
        self.assertTrue(self.client.post("/map/route", json=SNAPSHOT).json()["available"])
        self.assertEqual(len(self.prompts), 4)

    def test_an_invented_route_is_refused_and_not_saved(self):
        self.replies += [plan((0, "nothing"), (9, "main"), (1, "Reader"))]
        response = self.client.get("/map/route", params=SNAPSHOT)
        self.assertEqual(response.status_code, 502)
        self.assertIsNone(storage.saved_insight(self.database, **SNAPSHOT, path="route:v1"))

    def test_without_a_key_the_reason_is_told_and_nothing_is_sent(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "cloud"}):
            data = self.client.get("/map/route", params=SNAPSHOT).json()
        self.assertFalse(data["available"])
        self.assertIn("Ключ API не задан", data["reason"])
        self.assertEqual(self.prompts, [])

    def test_symbols_cover_decorators_and_methods(self):
        ranges = route.symbol_ranges(repository.SourceFile("a.py", "@deco\ndef f():\n    pass\n\nclass C:\n    @property\n    def x(self):\n        return 1\n"))
        self.assertEqual(ranges, {"f": (1, 3), "C": (5, 8), "C.x": (6, 8)})

    def test_a_property_is_shown_by_the_code_that_reads_it(self):
        ranges = route.symbol_ranges(repository.SourceFile("a.py", (
            "class C:\n    @property\n    def x(self):\n        return 1\n\n"
            "    @x.setter\n    def x(self, value):\n        pass\n\n    @x.deleter\n    def x(self):\n        pass\n"
            "\n    y = property()\n\n    @y.setter\n    def y(self, value):\n        pass\n"
        )))
        self.assertEqual(ranges, {"C": (1, 18), "C.x": (2, 4), "C.y": (16, 18)})


if __name__ == "__main__":
    unittest.main()
