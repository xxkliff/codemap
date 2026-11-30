import json
import os
import unittest
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from codemap import qa
from codemap.storage import SearchChunk

CHUNK = SearchChunk(id=7, path="pkg/mod.py", start_line=10, end_line=12, text="def f(x):\n    return int(x)\n")
ANSWER = {"answer": "Функция f вызывает int.", "citations": [{"chunk_id": 7, "start_line": 11, "end_line": 11}]}
MAP = {"groups": [{
    "name": "Модуль", "description": "Преобразует значения.",
    "citations": [{"chunk_id": 7, "start_line": 10, "end_line": 11}],
}]}


def completion(content):
    return BytesIO(json.dumps({"choices": [{"message": {"content": content}}]}).encode())


class ApiClientTests(unittest.TestCase):
    def setUp(self):
        environment = {"CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_OLLAMA_MODEL": "ignored"}
        for name in ("CODEMAP_LLM_BASE_URL", "CODEMAP_LLM_MODEL", "CODEMAP_LLM_DISABLE_THINKING"):
            environment[name] = ""
        self.enterContext(patch.dict(os.environ, environment))
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))

    def test_deepseek_request_shape(self):
        self.transport.return_value = completion(json.dumps(ANSWER))
        result = qa.ask_ollama("Что делает f?", [CHUNK])

        self.assertEqual(result.answer, ANSWER["answer"])
        request, = self.transport.call_args.args
        self.assertEqual(request.full_url, "https://api.deepseek.com/chat/completions")
        self.assertEqual(request.get_header("Authorization"), "Bearer sk-test")
        body = json.loads(request.data)
        self.assertEqual(body["model"], "deepseek-flash")
        self.assertEqual(body["response_format"], {"type": "json_object"})
        self.assertEqual(body["thinking"], {"type": "disabled"})
        self.assertNotIn("format", body)
        self.assertIn("json", body["messages"][0]["content"].lower())
        prompt = json.loads(body["messages"][-1]["content"])
        self.assertEqual(prompt["question"], "Что делает f?")
        self.assertEqual(prompt["chunks"][0]["id"], 7)

    def test_map_uses_same_client(self):
        self.transport.return_value = completion(json.dumps(MAP))
        self.assertEqual(qa.map_ollama([CHUNK]).groups[0].name, "Модуль")

    def test_custom_provider_keeps_thinking_untouched(self):
        self.transport.return_value = completion(json.dumps(ANSWER))
        with patch.dict(os.environ, {"CODEMAP_LLM_BASE_URL": "https://api.moonshot.ai/v1/", "CODEMAP_LLM_MODEL": "kimi-k3"}):
            qa.ask_ollama("q", [CHUNK])
        request, = self.transport.call_args.args
        self.assertEqual(request.full_url, "https://api.moonshot.ai/v1/chat/completions")
        body = json.loads(request.data)
        self.assertEqual(body["model"], "kimi-k3")
        self.assertNotIn("thinking", body)

    def test_blank_json_is_retried_once(self):
        self.transport.side_effect = [completion("   "), completion(json.dumps(ANSWER))]
        self.assertEqual(qa.ask_ollama("q", [CHUNK]).answer, ANSWER["answer"])
        self.assertEqual(self.transport.call_count, 2)

    def test_persistent_garbage_raises_invalid_response(self):
        self.transport.side_effect = lambda *_, **__: completion("not json")
        with self.assertRaises(qa.InvalidModelResponse):
            qa.ask_ollama("q", [CHUNK])
        self.assertEqual(self.transport.call_count, 2)

    def test_http_errors_become_readable_messages(self):
        for code, fragment in ((401, "Ключ API не принят"), (402, "недостаточно средств"), (429, "Слишком много")):
            with self.subTest(code=code):
                self.transport.side_effect = HTTPError("https://x", code, "err", {}, None)
                with self.assertRaises(qa.ModelUnavailable) as caught:
                    qa.ask_ollama("q", [CHUNK])
                self.assertIn(fragment, caught.exception.reason)

    def test_network_failure_is_reported(self):
        self.transport.side_effect = URLError("offline")
        with self.assertRaises(qa.ModelUnavailable) as caught:
            qa.ask_ollama("q", [CHUNK])
        self.assertIn("Нет соединения", caught.exception.reason)

    def test_schema_violations_are_rejected(self):
        bad = {"answer": "x", "citations": [{"chunk_id": 7, "start_line": "11", "end_line": 11}]}
        self.transport.side_effect = lambda *_, **__: completion(json.dumps(bad))
        with self.assertRaises(qa.InvalidModelResponse):
            qa.ask_ollama("q", [CHUNK])


class OllamaStaysDefaultTests(unittest.TestCase):
    def test_without_key_the_ollama_endpoint_is_used(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_OLLAMA_URL": "http://127.0.0.1:11434"}), patch(
            "codemap.qa.urlopen",
        ) as transport:
            transport.return_value = BytesIO(json.dumps({"message": {"content": json.dumps(ANSWER)}}).encode())
            qa.ask_ollama("q", [CHUNK])
        request, = transport.call_args.args
        self.assertTrue(request.full_url.endswith("/api/chat"))


if __name__ == "__main__":
    unittest.main()
