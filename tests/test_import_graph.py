import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient

from codemap import dependencies, repository, storage
from codemap.app import create_app


class ImportGraphTest(unittest.TestCase):
    def test_imports_resolve_only_to_python_files_in_the_snapshot(self):
        sources = {
            "src/demo/__init__.py": "",
            "src/demo/main.py": (
                "import demo.helpers as helpers, requests\n"
                "from . import helpers\n"
                "from .sub import runner\n"
                "from demo.helpers import calculate\n"
                "from __future__ import annotations\n"
                "# import demo.broken\n"
                "text = 'import demo.broken'\n"
            ),
            "src/demo/helpers.py": "def calculate(): return 1\n",
            "src/demo/sub/runner.py": "from ..helpers import calculate\n",
            "src/demo/broken.py": "def incomplete(\n",
            "tests/test_demo.py": "from demo import main\n",
        }
        files = [repository.SourceFile(path, text) for path, text in sources.items()]
        self.assertEqual(dependencies.import_edges(files), [
            dependencies.ImportEdge("src/demo/main.py", "src/demo/helpers.py", [1, 2, 4]),
            dependencies.ImportEdge("src/demo/main.py", "src/demo/sub/runner.py", [3]),
            dependencies.ImportEdge("src/demo/sub/runner.py", "src/demo/helpers.py", [1]),
            dependencies.ImportEdge("tests/test_demo.py", "src/demo/main.py", [1]),
        ])

    def test_graph_uses_active_commit_and_links_to_python_nodes(self):
        database = Path(self.enterContext(TemporaryDirectory())) / "graph.sqlite3"
        client = self.enterContext(TestClient(create_app(database)))
        snapshot = {"repository": "fixture/graph", "sha": "1" * 40}
        files = [
            repository.SourceFile("README.md", "# Demo"),
            repository.SourceFile("demo.py", "VALUE = 1\n"),
            repository.SourceFile("tools/runner #1.py", "\nimport demo\n"),
            repository.SourceFile("broken.py", "def incomplete(\n"),
        ]
        storage.save_snapshot(database, **snapshot, files=files)

        result = client.get("/map/import-graph", params=snapshot)
        self.assertEqual(result.status_code, 200)
        data = result.json()
        self.assertEqual([node["path"] for node in data["nodes"]], ["broken.py", "demo.py", "tools/runner #1.py"])
        ranks = {node["path"]: node["rank"] for node in data["nodes"]}
        self.assertGreater(ranks["demo.py"], ranks["tools/runner #1.py"])
        self.assertAlmostEqual(sum(ranks.values()), 1)
        self.assertEqual(data["edges"], [{"source": "tools/runner #1.py", "target": "demo.py", "lines": [2], "names": ["demo"], "uses": []}])
        url = data["nodes"][-1]["file_url"]
        self.assertEqual(parse_qs(urlsplit(url).query), {
            "file": ["tools/runner #1.py"], "repository": [snapshot["repository"]], "sha": [snapshot["sha"]],
        })
        self.assertIn(f"/blob/{snapshot['sha']}/tools/runner%20%231.py", client.get(url).text)

        storage.save_snapshot(database, snapshot["repository"], "2" * 40, files)
        self.assertEqual(client.get("/map/import-graph", params=snapshot).status_code, 409)
        self.assertEqual(client.get(url).status_code, 409)


class ImportDetailsTest(unittest.TestCase):
    def files(self):
        return [
            repository.SourceFile("pkg/__init__.py", ""),
            repository.SourceFile("pkg/parsers.py", '"""Parsers."""\n\n\ndef parse_file(path):\n    """Read a file."""\n    return path\n\n\nclass Reader:\n    pass\n'),
            repository.SourceFile("pkg/report.py", "def render(rows):\n    return rows\n"),
            repository.SourceFile(
                "pkg/main.py",
                "from pkg.parsers import parse_file, Reader as R\n"
                "from pkg import report\n\n\n"
                "def main(path):\n"
                "    rows = parse_file(path)\n"
                "    R()\n"
                "    return report.render(rows)\n\n\n"
                "TOP = parse_file\n",
            ),
        ]

    def edge(self, target):
        edges = dependencies.import_edges(self.files())
        return next(edge for edge in edges if edge.source == "pkg/main.py" and edge.target == target)

    def test_edge_lists_imported_names(self):
        self.assertEqual(self.edge("pkg/parsers.py").names, ["Reader", "parse_file"])
        self.assertEqual(self.edge("pkg/report.py").names, ["report"])

    def test_edge_records_which_function_uses_which_name_in_line_order(self):
        uses = [(use.owner, use.name, use.line) for use in self.edge("pkg/parsers.py").uses]
        self.assertEqual(uses, [("main", "parse_file", 6), ("main", "Reader", 7), ("<модуль>", "parse_file", 11)])

    def test_module_attribute_access_is_recorded_as_member_use(self):
        uses = [(use.owner, use.name) for use in self.edge("pkg/report.py").uses]
        self.assertEqual(uses, [("main", "render")])

    def test_edges_with_details_still_compare_equal_without_them(self):
        self.assertEqual(self.edge("pkg/report.py"), dependencies.ImportEdge("pkg/main.py", "pkg/report.py", [2]))

    def test_top_level_symbols_have_kind_line_and_first_doc_line(self):
        symbols = dependencies.top_level_symbols(self.files()[1])
        self.assertEqual(
            [(s.name, s.kind, s.line, s.doc) for s in symbols],
            [("parse_file", "function", 4, "Read a file."), ("Reader", "class", 9, "")],
        )

    def test_broken_file_has_no_symbols(self):
        self.assertEqual(dependencies.top_level_symbols(repository.SourceFile("bad.py", "def (:\n")), [])


class EdgeCodeTest(unittest.TestCase):
    def test_edge_code_returns_both_files_and_definitions_of_imported_names(self):
        database = Path(self.enterContext(TemporaryDirectory())) / "edge.sqlite3"
        client = self.enterContext(TestClient(create_app(database)))
        snapshot = {"repository": "fixture/edge", "sha": "3" * 40}
        files = [
            repository.SourceFile("readers.py", 'import csv\n\n\n@cache\ndef read_records(path):\n    """Read."""\n    return csv.reader(path)\n\n\nclass Other:\n    pass\n'),
            repository.SourceFile("cli.py", "from readers import read_records, Other\n\n\ndef main():\n    return read_records('x')\n"),
        ]
        storage.save_snapshot(database, **snapshot, files=files)
        graph = client.get("/map/import-graph", params=snapshot).json()
        self.assertIn("/map/edge-code", graph["edge_code_url"])

        result = client.get(graph["edge_code_url"] + "&source=cli.py&target=readers.py")
        self.assertEqual(result.status_code, 200)
        data = result.json()
        self.assertEqual(data["edge"]["lines"], [1])
        self.assertEqual(data["source_lines"][0], "from readers import read_records, Other")
        self.assertEqual(data["target_lines"][4], "def read_records(path):")
        self.assertEqual(data["definitions"], [
            {"name": "read_records", "kind": "function", "start": 4, "end": 7},
            {"name": "Other", "kind": "class", "start": 10, "end": 11},
        ])
        self.assertFalse(data["truncated"])

        missing = client.get(graph["edge_code_url"] + "&source=readers.py&target=cli.py")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(client.get("/map/edge-code", params={**snapshot, "source": "cli.py", "target": "readers.py"}).status_code, 200)
        self.assertEqual(client.get("/map/edge-code", params={**snapshot, "sha": "4" * 40, "source": "cli.py", "target": "readers.py"}).status_code, 409)

    def test_long_files_are_cut(self):
        long = repository.SourceFile("big.py", "x = 1\n" * (dependencies.MAX_CODE_LINES + 5))
        code = dependencies.edge_code(long, repository.SourceFile("t.py", ""), [])
        self.assertEqual(len(code.source_lines), dependencies.MAX_CODE_LINES)
        self.assertTrue(code.truncated)


class RememberedImportsTest(unittest.TestCase):
    def test_the_same_files_are_parsed_once_and_a_changed_file_again(self):
        def files(code):
            return [repository.SourceFile("a.py", code), repository.SourceFile("b.py", "x = 1\n")]

        dependencies.analyzed_imports.cache_clear()
        first, second = {}, {}
        edges = dependencies.import_edges(files("import b\n"), first)
        edges.clear()  # the caller owns the list it gets
        first["a.py"].clear()
        self.assertEqual(len(dependencies.import_edges(files("import b\n"), second)), 1)
        self.assertEqual(second["a.py"], {"b": ("b.py", None)})
        self.assertEqual(dependencies.analyzed_imports.cache_info().misses, 1)
        self.assertEqual(dependencies.import_edges(files("y = 2\n")), [])
