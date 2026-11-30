import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import URLError

from fastapi.testclient import TestClient

from codemap import qa, repository, storage
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/expansion", "sha": "7" * 40}
FILES = [
    repository.SourceFile("shapes.py", "class Pyramid:\n    height = 3\n"),
    repository.SourceFile("other.py", "VALUE = 1\n"),
]


def completion(result):
    return BytesIO(json.dumps({"choices": [{"message": {"content": json.dumps(result)}}]}).encode())


class ModelSearchExpansionTest(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_PROVIDER": "", "CODEMAP_PLANNING": "", "CODEMAP_PORTABLE": "",
        }))
        self.addCleanup(qa.choose_provider, None)
        self.addCleanup(qa.choose_thorough, "local", None)
        self.addCleanup(qa.choose_thorough, "cloud", None)
        self.database = Path(self.enterContext(TemporaryDirectory())) / "expansion.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

        def reply(request, **kwargs):
            self.prompts.append((json.loads(json.loads(request.data)["messages"][-1]["content"]), kwargs))
            return completion({"keywords": ["Pyramid", "@height!"], "paths": []})

        self.transport.side_effect = reply

    def search(self, query, mode="text"):
        return self.client.get("/search", params={**SNAPSHOT, "query": query, "mode": mode}).json()

    def test_the_model_translates_a_russian_word_the_dictionary_does_not_know(self):
        data = self.search("пирамида")
        self.assertEqual([hit["path"] for hit in data["hits"]], ["shapes.py"])
        self.assertEqual(data["also_searched"], ["Pyramid", "height"])
        self.assertLessEqual(self.prompts[0][1]["timeout"], 30)

    def test_the_same_question_asks_the_model_only_once(self):
        self.search("пирамида")
        self.search("пирамида")
        self.assertEqual(len(self.prompts), 1)

    def test_english_queries_do_not_wait_for_the_model(self):
        data = self.search("Pyramid")
        self.assertEqual([hit["path"] for hit in data["hits"]], ["shapes.py"])
        self.assertEqual(data["also_searched"], [])
        self.assertEqual(self.prompts, [])

    def test_a_failing_model_leaves_the_plain_search_working(self):
        self.transport.side_effect = URLError("offline")
        data = self.search("пирамида")
        self.assertEqual(data["hits"], [])
        self.assertEqual(data["also_searched"], [])
        self.assertEqual(self.search("VALUE")["hits"][0]["path"], "other.py")

    def test_without_a_model_nothing_is_sent(self):
        with patch.dict(os.environ, {"CODEMAP_LLM_PROVIDER": "cloud", "CODEMAP_LLM_API_KEY": ""}):
            data = self.search("пирамида")
        self.assertEqual(data["also_searched"], [])
        self.assertEqual(self.prompts, [])


if __name__ == "__main__":
    unittest.main()
