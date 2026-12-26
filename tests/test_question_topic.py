import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from codemap import qa, repository, storage
from codemap.app import create_app

SNAPSHOT = {"repository": "fixture/topic", "sha": "8" * 40}
FILES = [repository.SourceFile("pkg/weather.py", "def weather():\n    return 'sunny'\n")]
OFF_TOPIC = {"answer": None, "citations": [], "off_topic": True}


class QuestionTopicTest(unittest.TestCase):
    """The questions tab answers only about the code of the repository."""

    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "CODEMAP_LLM_API_KEY": "sk-test", "CODEMAP_LLM_BASE_URL": "https://api.example.test",
            "CODEMAP_LLM_MODEL": "", "CODEMAP_PORTABLE": "", "CODEMAP_PLANNING": "1", "CODEMAP_ANSWER_STYLE": "",
        }))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "topic.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        storage.save_snapshot(self.database, **SNAPSHOT, files=FILES)
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.prompts = []

    def model_replies(self, *contents):
        replies = iter(contents)

        def reply(request, **_):
            self.prompts.append([message["content"] for message in json.loads(request.data)["messages"]])
            body = {"choices": [{"message": {"content": json.dumps(next(replies))}}]}
            return BytesIO(json.dumps(body).encode())

        self.transport.side_effect = reply

    def ask(self, path, question):
        return self.client.post(path, json={**SNAPSHOT, "question": question})

    def test_off_topic_question_is_refused_after_the_plan_without_asking_for_an_answer(self):
        self.model_replies({"keywords": ["weather"], "paths": [], "off_topic": True})
        response = self.ask("/question", "Какая погода в Москве?")
        result = response.json()
        self.assertEqual((result["answer"], result["sources"], result["status"]), (qa.OFF_TOPIC_ANSWER, [], "off_topic"))
        self.assertEqual(len(self.prompts), 1)
        self.assertIn("off_topic", self.prompts[0][0])

    def test_refusal_from_the_answer_step_is_kept_out_of_the_dialogue(self):
        plan = {"keywords": ["weather"], "paths": ["pkg/weather.py"]}
        self.model_replies(plan, OFF_TOPIC, plan, {"answer": None, "citations": []})
        self.assertEqual(self.ask("/question", "weather tomorrow?").json()["answer"], qa.OFF_TOPIC_ANSWER)
        self.assertIsNone(self.ask("/question", "weather что возвращает?").json()["answer"])
        self.assertNotIn(qa.OFF_TOPIC_ANSWER, self.prompts[-1][-1])

    def test_off_topic_question_is_not_sent_to_deepwiki(self):
        self.model_replies({"keywords": [], "paths": [], "off_topic": True})
        with patch("codemap.deepwiki.ask") as ask:
            response = self.ask("/question/deepwiki", "Напиши стих про кота")
        self.assertEqual((response.status_code, response.json()["detail"]), (422, qa.OFF_TOPIC_ANSWER))
        ask.assert_not_called()


if __name__ == "__main__":
    unittest.main()
