import unittest

from codemap import dependencies, execution, repository


SOURCES = {
    "src/demo/__init__.py": "from .analysis import summarize\n",
    "src/demo/__main__.py": "from .cli import main\n\nmain()\n",
    "src/demo/cli.py": (
        "from . import parsers\n"
        "from . import summarize\n"
        "from .report import render\n\n"
        "def main():\n"
        "    \"\"\"Запускает программу.\"\"\"\n"
        "    rows = parsers.read('x')\n"
        "    result = summarize(rows)\n"
        "    print(render(result))\n"
    ),
    "src/demo/parsers.py": "def read(path):\n    return clean([path])\n\ndef clean(rows):\n    return rows\n",
    "src/demo/analysis.py": "def summarize(rows):\n    return len(rows)\n",
    "src/demo/report.py": "class Table:\n    def __init__(self):\n        self.x = format_line(1)\n\ndef format_line(v):\n    return v\n\ndef render(result):\n    return Table()\n",
    "tests/test_cli.py": "from demo.cli import main\nmain()\n",
}


def run(entry=""):
    files = [repository.SourceFile(path, text) for path, text in SOURCES.items()]
    bindings = {}
    dependencies.import_edges(files, bindings)
    return execution.execution(files, bindings, entry)


class ExecutionTest(unittest.TestCase):
    def test_calls_are_listed_in_the_order_they_run(self):
        result = run()
        self.assertEqual(result.entry.path, "src/demo/__main__.py")
        names = [(step.depth, step.name) for step in result.steps]
        self.assertEqual(names, [
            (0, "<запуск>"), (1, "main"), (2, "read"), (3, "clean"), (2, "summarize"),
            (2, "render"), (3, "Table"), (4, "format_line"),
        ])

    def test_step_knows_who_called_it_and_where_it_is_defined(self):
        step = next(item for item in run().steps if item.name == "read")
        self.assertEqual((step.path, step.caller, step.caller_path, step.call_line), ("src/demo/parsers.py", "main", "src/demo/cli.py", 7))
        self.assertEqual(step.start, 1)
        main = next(item for item in run().steps if item.name == "main")
        self.assertEqual(main.doc, "Запускает программу.")

    def test_tests_are_not_entry_points_and_unknown_entry_falls_back(self):
        result = run("nope::")
        self.assertEqual([entry.path for entry in result.entries], ["src/demo/__main__.py", "src/demo/cli.py"])
        self.assertEqual(result.entry.path, "src/demo/__main__.py")

    def test_project_without_entry_point_has_no_steps(self):
        files = [repository.SourceFile("lib.py", "def f():\n    return 1\n")]
        bindings = {}
        dependencies.import_edges(files, bindings)
        result = execution.execution(files, bindings)
        self.assertEqual((result.entries, result.entry, result.steps), ([], None, []))

    def test_recursion_and_repeats_do_not_loop(self):
        files = [repository.SourceFile("main.py", "def a():\n    a()\n    b()\n    b()\n\ndef b():\n    return 1\n\nif __name__ == '__main__':\n    a()\n")]
        bindings = {}
        dependencies.import_edges(files, bindings)
        steps = execution.execution(files, bindings).steps
        self.assertEqual([(s.name, s.repeated) for s in steps], [("<запуск>", False), ("a", False), ("b", False), ("b", True)])

    def test_exceptions_are_not_steps_and_alias_calls_show_every_branch(self):
        source = (
            "from lib import parse_csv, parse_json\n"
            "from errors import Bad\n\n"
            "def run(fmt):\n"
            "    if fmt == 'csv':\n"
            "        parser = parse_csv\n"
            "    elif fmt == 'json':\n"
            "        parser = parse_json\n"
            "    else:\n"
            "        raise Bad('x')\n"
            "    return parser('f')\n\n"
            "if __name__ == '__main__':\n"
            "    run('csv')\n"
        )
        files = [
            repository.SourceFile("main.py", source),
            repository.SourceFile("lib.py", "def parse_csv(p):\n    return 1\n\ndef parse_json(p):\n    return 2\n"),
            repository.SourceFile("errors.py", "class Bad(Exception):\n    pass\n"),
        ]
        bindings = {}
        dependencies.import_edges(files, bindings)
        names = [(s.depth, s.name) for s in execution.execution(files, bindings).steps]
        self.assertEqual(names, [(0, "<запуск>"), (1, "run"), (2, "parse_csv"), (2, "parse_json")])


class ExecutionApiTest(unittest.TestCase):
    def test_endpoint_returns_numbered_steps_with_links(self):
        from pathlib import Path
        from tempfile import TemporaryDirectory
        from fastapi.testclient import TestClient
        from codemap import storage
        from codemap.app import create_app

        database = Path(self.enterContext(TemporaryDirectory())) / "flow.sqlite3"
        client = self.enterContext(TestClient(create_app(database)))
        snapshot = {"repository": "fixture/flow", "sha": "5" * 40}
        storage.save_snapshot(database, **snapshot, files=[repository.SourceFile(p, t) for p, t in SOURCES.items()])
        data = client.get("/map/execution", params=snapshot).json()
        self.assertEqual(data["entry"], "src/demo/__main__.py::")
        self.assertEqual([step["index"] for step in data["steps"]], list(range(1, 9)))
        read = data["steps"][2]
        self.assertEqual(read["name"], "read")
        self.assertIn("start_line=1", read["url"])
        self.assertIn("file=src%2Fdemo%2Fcli.py", read["call_url"])
        self.assertEqual(client.get("/map/execution", params={**snapshot, "entry": "src/demo/cli.py::main"}).json()["steps"][0]["name"], "main")
        self.assertEqual(client.get("/map/execution", params={**snapshot, "sha": "6" * 40}).status_code, 409)

        lines = client.get(data["lines_url"] + "&path=src/demo/cli.py&start=5&end=7").json()
        self.assertEqual((lines["start"], lines["end"], lines["truncated"]), (5, 7, False))
        self.assertEqual(lines["lines"][0], "def main():")
        self.assertEqual(client.get(data["lines_url"] + "&path=nope.py&start=1&end=2").status_code, 404)


if __name__ == "__main__":
    unittest.main()
