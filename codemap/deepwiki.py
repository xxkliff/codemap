"""Клиент MCP-сервера DeepWiki: спрашивает у него о публичном репозитории GitHub.

Сервер работает по Streamable HTTP: JSON-RPC в теле POST, ответ приходит обычным JSON или потоком SSE.
Ответ DeepWiki не проверяется по снимку CodeMap, поэтому приложение показывает его отдельно от своих ответов.
"""
import json
import os
import re
from dataclasses import dataclass
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.request import Request, urlopen

DEFAULT_URL = "https://mcp.deepwiki.com/mcp"
TOOL = "ask_wiki_question"
GITHUB_API = "https://api.github.com/repos/"
NOT_INDEXED = "Repository not found"
PROTOCOL_VERSION = "2025-03-26"
REPOSITORY = re.compile(r"^[\w.-]+/[\w.-]+$")
SEARCH_LINK = re.compile(r"https://deepwiki\.com/search/\S+")
FENCED = re.compile(r"(^[ \t]*```.*?(?:^[ \t]*```[ \t]*$|\Z))", re.M | re.S)
SEE_ALSO = re.compile(r"\n*Wiki pages you might want to explore:.*", re.S)
SEARCH_LINE = re.compile(r"\n*View this search on DeepWiki:.*", re.S)


class DeepWikiUnavailable(Exception):
    """DeepWiki недоступен или вернул ошибку. Текст подходит для показа пользователю."""


@dataclass
class Answer:
    text: str
    url: str | None
    server: str
    tool: str
    arguments: dict[str, str]


def server_url() -> str:
    return os.environ.get("CODEMAP_DEEPWIKI_URL", "").strip() or DEFAULT_URL


def post(url: str, payload: dict, timeout: float, session: str | None = None) -> tuple[str, str | None]:
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if session:
        headers["Mcp-Session-Id"] = session
    request = Request(url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.read().decode("utf-8", "replace"), response.headers.get("Mcp-Session-Id")
    except HTTPError as error:
        raise DeepWikiUnavailable(f"DeepWiki ответил ошибкой {error.code}. Повторите запрос позже.") from error
    except (OSError, HTTPException) as error:
        raise DeepWikiUnavailable("Не удалось связаться с DeepWiki. Проверьте подключение к интернету.") from error


def messages(body: str) -> list[dict]:
    """Сообщения JSON-RPC из тела ответа: SSE-кадры `data: ...` либо один JSON."""
    text = body.strip()
    if text.startswith("{") or text.startswith("["):
        parsed = json.loads(text)
        return parsed if isinstance(parsed, list) else [parsed]
    found = []
    for frame in re.split(r"\r?\n\r?\n", text):
        data = "\n".join(line[5:].strip() for line in frame.splitlines() if line.startswith("data:"))
        if data:
            found.append(json.loads(data))
    return found


def reply(body: str, request_id: int) -> dict:
    try:
        for message in messages(body):
            if message.get("id") == request_id:
                if "error" in message:
                    raise DeepWikiUnavailable("DeepWiki не смог ответить на этот вопрос.")
                return message.get("result") or {}
    except (ValueError, AttributeError) as error:
        raise DeepWikiUnavailable("DeepWiki вернул ответ в неожиданном формате.") from error
    raise DeepWikiUnavailable("DeepWiki вернул пустой ответ.")


def clean(text: str) -> tuple[str, str | None]:
    """Убирает служебные хвосты DeepWiki и возвращает чистый текст и ссылку на этот поиск."""
    link = SEARCH_LINK.search(text)
    text = SEARCH_LINE.sub("", SEE_ALSO.sub("", text))
    # Outside code blocks "#" is a heading, inside them it is a comment.
    parts = FENCED.split(text)
    text = "".join(part if index % 2 else re.sub(r"^#+\s*", "", part, flags=re.M) for index, part in enumerate(parts))
    return text.strip(), link.group(0).rstrip(".,)") if link else None


def canonical_name(repository: str, timeout: float = 10) -> str:
    """Имя репозитория с регистром, как на GitHub: GitHub регистр не различает, а DeepWiki различает."""
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "codemap"}
    try:
        with urlopen(Request(GITHUB_API + repository, headers=headers), timeout=timeout) as response:
            name = json.load(response).get("full_name")
    except (OSError, HTTPException, ValueError, AttributeError):
        return repository
    return name if isinstance(name, str) and name.lower() == repository.lower() else repository


def ask(repository: str, question: str, timeout: float = 120) -> Answer:
    if not REPOSITORY.match(repository):
        raise DeepWikiUnavailable("Имя репозитория должно быть в формате владелец/репозиторий.")
    url = server_url()
    _, session = post(url, {
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": PROTOCOL_VERSION, "capabilities": {},
                   "clientInfo": {"name": "codemap", "version": "1.0"}},
    }, timeout, None)
    post(url, {"jsonrpc": "2.0", "method": "notifications/initialized"}, timeout, session)

    def call(name: str, request_id: int) -> tuple[dict, dict, str]:
        arguments = {"repoName": name, "question": question}
        body, _ = post(url, {
            "jsonrpc": "2.0", "id": request_id, "method": "tools/call",
            "params": {"name": TOOL, "arguments": arguments},
        }, timeout, session)
        result = reply(body, request_id)
        text = "\n".join(
            part.get("text", "") for part in result.get("content", []) if isinstance(part, dict) and part.get("type") == "text"
        ).strip()
        return arguments, result, text

    arguments, result, text = call(repository, 2)
    if result.get("isError") and NOT_INDEXED in text:
        name = canonical_name(repository)
        if name != repository:
            arguments, result, text = call(name, 3)
        if result.get("isError") and NOT_INDEXED in text:
            raise DeepWikiUnavailable(
                f"DeepWiki ещё не проиндексировал этот репозиторий. Откройте https://deepwiki.com/{name}, "
                "нажмите Index Repository и повторите вопрос через несколько минут."
            )
    if result.get("isError") or not text:
        raise DeepWikiUnavailable(text or "DeepWiki не вернул ответ на этот вопрос.")
    answer, link = clean(text)
    return Answer(answer, link, url, TOOL, arguments)
