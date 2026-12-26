import json
import os
import subprocess
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.parse import parse_qs, unquote, urlsplit

from fastapi.testclient import TestClient

from codemap import repository, storage
from codemap.app import create_app


QUESTION = "Где преобразуется значение опции в целое число?"
PATH = "src/Option #1.py"
OLDER = "codemap-fixture/older"
NEWER = "codemap-fixture/newer"


def git(directory, *arguments):
    environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    environment.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
    completed = subprocess.run(
        ["git", *arguments], cwd=directory, env=environment, capture_output=True, check=True,
    )
    return completed.stdout


def make_checkout(directory, marker):
    source = directory / PATH
    source.parent.mkdir(parents=True)
    source.write_bytes((
        "def convert_option_value(raw: str) -> int:\n"
        "\n"
        "    value = int(raw)\n"
        "    return value\n"
        f"{marker} = True\n"
    ).encode("utf-8"))
    git(directory, "init", "--template=", "--initial-branch=main", "--object-format=sha1")
    git(directory, "-c", "core.autocrlf=false", "add", "--", PATH)
    git(
        directory, "-c", "user.name=CodeMap Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "--no-gpg-sign", "-m", "CodeMap question fixture",
    )
    return git(directory, "rev-parse", "HEAD").decode("ascii").strip()


class RepositoryQuestionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(cls.enterClassContext(TemporaryDirectory(prefix="codemap-qa-")))
        cls.checkouts = {OLDER: root / "older", NEWER: root / "newer"}
        cls.shas = {
            OLDER: make_checkout(cls.checkouts[OLDER], "OLD_SNAPSHOT_MARKER"),
            NEWER: make_checkout(cls.checkouts[NEWER], "NEW_SNAPSHOT_MARKER"),
        }

    def setUp(self):
        self.enterContext(patch.dict(os.environ, {"CODEMAP_LLM_API_KEY": "", "CODEMAP_LLM_PROVIDER": "local", "CODEMAP_PLANNING": "0", "CODEMAP_ANSWER_STYLE": "short"}))
        self.database = Path(self.enterContext(TemporaryDirectory())) / "question.sqlite3"
        self.client = self.enterContext(TestClient(create_app(self.database)))
        self.transport = self.enterContext(patch("codemap.qa.urlopen"))
        self.import_repository(OLDER)

    def import_repository(self, name):
        with patch("codemap.repository.clone_repository", return_value=self.checkouts[name]):
            response = self.client.post(
                "/import", data={"url": f"https://github.com/{name}"}, follow_redirects=False,
            )
        self.assertEqual(response.status_code, 303)

    def ask(self, name=OLDER, question=QUESTION):
        return self.client.post(
            "/question", json={"question": question, "repository": name, "sha": self.shas[name]},
        )

    def ollama_replies(self, make_reply):
        def write_reply(request, *_args, **_kwargs):
            body = json.loads(request.data)
            self.assertFalse(body["stream"])
            self.assertIsInstance(body["format"], dict)
            prompt = json.loads(body["messages"][-1]["content"])
            result = make_reply(prompt)
            return BytesIO(json.dumps({"message": {"content": json.dumps(result)}}).encode())

        self.transport.side_effect = write_reply

    def valid_reply(self, prompt):
        chunk = next(
            chunk for chunk in prompt["chunks"]
            if chunk["path"] == PATH and chunk["start_line"] <= 3 <= 4 <= chunk["end_line"]
        )
        return {
            "answer": "Функция convert_option_value вызывает int(raw) и возвращает полученное значение.",
            "citations": [{"chunk_id": chunk["id"], "start_line": 3, "end_line": 4}],
        }

    def test_answer_cites_the_saved_git_object_and_opens_range(self):
        def reply(prompt):
            self.assertEqual(prompt["question"], QUESTION)
            return self.valid_reply(prompt)

        self.ollama_replies(reply)
        response = self.ask()
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertIn("int(raw)", result["answer"])
        source, = result["sources"]
        sha = self.shas[OLDER]
        url = urlsplit(source["github_url"])
        self.assertEqual((url.scheme, url.netloc), ("https", "github.com"))
        self.assertEqual(url.path, f"/{OLDER}/blob/{sha}/src/Option%20%231.py")
        self.assertEqual(url.fragment, "L3-L4")
        self.assertEqual((source["path"], source["start_line"], source["end_line"]), (PATH, 3, 4))

        # codemap-citation-check against the local commit that supplied the snapshot.
        decoded_path = unquote(url.path.split(f"/blob/{sha}/", 1)[1])
        tracked = git(self.checkouts[OLDER], "ls-tree", "-rz", "--name-only", sha).decode().split("\0")
        self.assertIn(decoded_path, tracked)
        lines = git(self.checkouts[OLDER], "show", f"{sha}:{decoded_path}").decode().splitlines()
        self.assertEqual(lines[source["start_line"] - 1:source["end_line"]], [
            "    value = int(raw)", "    return value",
        ])
        location = urlsplit(source["file_url"])
        params = parse_qs(location.query)
        self.assertEqual(params["file"], [decoded_path])
        self.assertEqual(params["sha"], [sha])
        self.assertEqual(params["repository"], [OLDER])
        self.assertEqual((params["start_line"], params["end_line"]), (["3"], ["4"]))
        file_view = self.client.get(source["file_url"])
        self.assertEqual(file_view.status_code, 200)
        self.assertIn(f'<h2 id="file-title"><code>{PATH}</code></h2>', file_view.text)
        self.assertIn(source["github_url"], file_view.text)
        self.assertIn('id="cited-lines"', file_view.text)
        self.assertIn('data-mobile-view="file"', file_view.text)

    def test_insufficient_evidence_returns_no_answer_or_sources(self):
        self.ollama_replies(lambda prompt: {"answer": None, "citations": []})
        response = self.ask(question="В какой облачный сервис отправляется значение опции?")
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertEqual((result["answer"], result["sources"], result["status"]), (None, [], "unverified"))
        self.transport.assert_called_once()

    def test_invented_or_out_of_bounds_citations_are_rejected(self):
        def reply(prompt):
            result = self.valid_reply(prompt)
            citation = dict(result["citations"][0])
            if invalid == "chunk":
                citation["chunk_id"] = max(chunk["id"] for chunk in prompt["chunks"]) + 1
            else:
                citation.update(start_line=90, end_line=95)
            # A valid citation cannot lend support to an invalid one.
            result["citations"].append(citation)
            return result

        self.ollama_replies(reply)
        for invalid in ("chunk", "lines"):
            with self.subTest(invalid=invalid):
                response = self.ask()
                self.assertEqual(response.status_code, 200)
                result = response.json()
                self.assertEqual((result["answer"], result["sources"], result["status"]), (None, [], "unverified"))

    def test_switch_queries_only_the_new_snapshot(self):
        received = []

        def reply(prompt):
            received.append(json.dumps(prompt["chunks"], ensure_ascii=False))
            return self.valid_reply(prompt)

        self.ollama_replies(reply)
        old = self.ask()
        self.assertEqual(old.status_code, 200)
        old_source, = old.json()["sources"]
        self.import_repository(NEWER)
        stale = self.ask()
        self.assertEqual(stale.status_code, 409)
        self.assertEqual(len(received), 1)
        fresh = self.ask(NEWER)
        self.assertEqual(fresh.status_code, 200)
        fresh_source, = fresh.json()["sources"]
        self.assertIn("OLD_SNAPSHOT_MARKER", received[0])
        self.assertIn("NEW_SNAPSHOT_MARKER", received[1])
        self.assertNotIn("OLD_SNAPSHOT_MARKER", received[1])
        self.assertIn(f"/{NEWER}/blob/{self.shas[NEWER]}/", fresh_source["github_url"])
        stale_file_view = self.client.get(old_source["file_url"])
        self.assertEqual(stale_file_view.status_code, 409)
        self.assertNotIn(old_source["github_url"], stale_file_view.text)
        self.assertNotIn('id="cited-lines"', stale_file_view.text)

    def test_replacement_during_generation_discards_the_stale_answer(self):
        def reply(prompt):
            sha = self.shas[NEWER]
            files = repository.read_sources(self.checkouts[NEWER], sha)
            storage.save_snapshot(self.database, NEWER, sha, files)
            return self.valid_reply(prompt)

        self.ollama_replies(reply)
        response = self.ask()
        self.assertEqual(response.status_code, 409)
        self.assertNotIn("sources", response.json())
