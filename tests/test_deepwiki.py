import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from codemap import deepwiki, repository, storage
from codemap.app import create_app

ANSWER = (
    "Формат проверяет `Version` в `version.py`.\n\n## Notes\n\nКоротко.\n\n"
    "Wiki pages you might want to explore:\n- [Version (pypa/packaging)](/wiki/pypa/packaging#2.1)\n\n"
    "View this search on DeepWiki: https://deepwiki.com/search/abc-123\n"
)


def sse(message: dict) -> str:
    return f"event: message\r\ndata: {json.dumps(message)}\r\n\r\n"


def tool_result(text: str, error: bool = False) -> str:
    return sse({"jsonrpc": "2.0", "id": 2, "result": {"content": [{"type": "text", "text": text}], "isError": error}})


class DeepWikiClientTest(unittest.TestCase):
    def ask(self, call_body: str):
        calls = []

        def post(url, payload, timeout, session=None):
            calls.append((url, payload))
            return (sse({"jsonrpc": "2.0", "id": 1, "result": {}}) if payload.get("id") == 1 else
                    "" if payload.get("id") is None else call_body), None

        with patch.dict(os.environ, {"CODEMAP_DEEPWIKI_URL": ""}), patch("codemap.deepwiki.post", side_effect=post):
            return deepwiki.ask("pypa/packaging", "Где проверяется версия?"), calls

    def test_calls_the_ask_tool_and_strips_service_tail(self):
        answer, calls = self.ask(tool_result(ANSWER))
        self.assertEqual([payload.get("method") for _, payload in calls], ["initialize", "notifications/initialized", "tools/call"])
        self.assertEqual(calls[2][1]["params"], {"name": "ask_wiki_question", "arguments": {
            "repoName": "pypa/packaging", "question": "Где проверяется версия?"}})
        self.assertEqual(answer.url, "https://deepwiki.com/search/abc-123")
        self.assertEqual(answer.text, "Формат проверяет `Version` в `version.py`.\n\nNotes\n\nКоротко.")
        self.assertEqual((answer.server, answer.tool), ("https://mcp.deepwiki.com/mcp", "ask_wiki_question"))

    def test_plain_json_response_is_understood(self):
        body = json.dumps({"jsonrpc": "2.0", "id": 2, "result": {"content": [{"type": "text", "text": "Ответ"}]}})
        self.assertEqual(self.ask(body)[0].text, "Ответ")

    def test_tool_error_and_empty_answer_are_reported(self):
        for body in (tool_result("Репозиторий не найден", error=True), tool_result(""), "event: message\r\n\r\n"):
            with self.subTest(body=body), self.assertRaises(deepwiki.DeepWikiUnavailable):
                self.ask(body)

    def test_repository_name_is_checked_before_any_request(self):
        with patch("codemap.deepwiki.post") as post, self.assertRaises(deepwiki.DeepWikiUnavailable):
            deepwiki.ask("../etc/passwd", "вопрос")
        post.assert_not_called()


class DeepWikiNotIndexedTest(unittest.TestCase):
    """DeepWiki различает регистр имени, а CodeMap хранит имя строчными буквами."""

    def ask(self, indexed):
        names = []

        def post(url, payload, timeout, session=None):
            if payload.get("method") != "tools/call":
                return "{}", "session"
            name = payload["params"]["arguments"]["repoName"]
            names.append(name)
            found = name == indexed
            text = "Ответ" if found else f"Error processing question: Repository not found. Requested repos: {name}"
            result = {"content": [{"type": "text", "text": text}], "isError": not found}
            return json.dumps({"jsonrpc": "2.0", "id": payload["id"], "result": result}), None

        github = BytesIO(json.dumps({"full_name": "h44i/File_Analyzer"}).encode())
        with patch("codemap.deepwiki.post", side_effect=post), patch("codemap.deepwiki.urlopen", return_value=github):
            return deepwiki.ask("h44i/file_analyzer", "Где вход?"), names

    def test_retries_with_the_name_as_written_on_github(self):
        answer, names = self.ask("h44i/File_Analyzer")
        self.assertEqual(answer.text, "Ответ")
        self.assertEqual(names, ["h44i/file_analyzer", "h44i/File_Analyzer"])
        self.assertEqual(answer.arguments["repoName"], "h44i/File_Analyzer")

    def test_explains_how_to_index_a_repository_deepwiki_does_not_have(self):
        with self.assertRaises(deepwiki.DeepWikiUnavailable) as raised:
            self.ask(None)
        self.assertIn("https://deepwiki.com/h44i/File_Analyzer,", str(raised.exception))


class DeepWikiEndpointTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"CODEMAP_PLANNING": "0"}))  # no model call before DeepWiki
        self.database = Path(self.enterContext(TemporaryDirectory())) / "wiki.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        self.snapshot = {"repository": "fixture/wiki", "sha": "b" * 40}
        storage.save_snapshot(self.database, **self.snapshot, files=[repository.SourceFile("example.py", "valid = True\n")])

    def test_answer_is_returned_with_the_mcp_call_and_not_saved_to_history(self):
        answer = deepwiki.Answer("Ответ", "https://deepwiki.com/search/x", "https://mcp.deepwiki.com/mcp",
                                 "ask_wiki_question", {"repoName": "fixture/wiki", "question": "valid?"})
        with patch("codemap.deepwiki.ask", return_value=answer) as ask:
            response = self.client.post("/question/deepwiki", json={**self.snapshot, "question": "valid?"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["call"]["tool"], "ask_wiki_question")
        self.assertEqual(response.json()["url"], "https://deepwiki.com/search/x")
        ask.assert_called_once_with("fixture/wiki", "valid?")
        self.assertEqual(self.client.get("/question/history", params=self.snapshot).json(), [])

    def test_unavailable_server_gives_a_readable_error(self):
        with patch("codemap.deepwiki.ask", side_effect=deepwiki.DeepWikiUnavailable("Не удалось связаться с DeepWiki.")):
            response = self.client.post("/question/deepwiki", json={**self.snapshot, "question": "valid?"})
        self.assertEqual((response.status_code, response.json()["detail"]), (502, "Не удалось связаться с DeepWiki."))

    def test_unknown_snapshot_never_reaches_deepwiki(self):
        with patch("codemap.deepwiki.ask") as ask:
            response = self.client.post("/question/deepwiki", json={"repository": "none/none", "sha": "c" * 40, "question": "q"})
        self.assertGreaterEqual(response.status_code, 400)
        ask.assert_not_called()

    def test_workspace_exposes_the_deepwiki_url(self):
        self.assertTrue(self.client.get("/workspace").json()["urls"]["deepwiki"].endswith("/question/deepwiki"))


if __name__ == "__main__":
    unittest.main()
