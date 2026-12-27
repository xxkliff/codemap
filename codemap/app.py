import json
import re
import os
import sqlite3
import time
from collections.abc import Callable, Iterator
from contextlib import asynccontextmanager, contextmanager, suppress
from dataclasses import dataclass, field
from hashlib import sha256
from ipaddress import ip_address
from itertools import accumulate
from pathlib import Path
from urllib.parse import urlsplit
from threading import Lock
from typing import Annotated, Literal
from weakref import WeakValueDictionary

from fastapi import FastAPI, Form, HTTPException, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.responses import HTMLResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field, StringConstraints, ValidationError
from pygments.lexers.python import PythonLexer
from pygments.token import Comment, Keyword, Name, Number, Operator, String
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers

from codemap import dependencies, deepwiki, execution, guide, import_jobs, launcher, qa, repository, route, search, storage, subscription
from codemap import overview as graph_overview

PACKAGE = Path(__file__).resolve().parent
DEFAULT_DATABASE = PACKAGE.parent / "data" / "codemap.sqlite3"
PYTHON_SYNTAX_CLASSES = {
    Keyword: "syntax-keyword",
    Operator.Word: "syntax-keyword",
    Name.Function: "syntax-function",
    Name.Builtin: "syntax-function",
    Name.Class: "syntax-function",
    Number: "syntax-number",
    String: "syntax-string",
    Comment: "syntax-comment",
}


@dataclass
class Directory:
    folders: dict[str, "Directory"] = field(default_factory=dict)
    files: list[tuple[str, str]] = field(default_factory=list)


class SnapshotIdentity(BaseModel):
    repository: str = Field(min_length=3, max_length=140)
    sha: str = Field(pattern=r"^[0-9a-f]{40}(?:[0-9a-f]{24})?$")


class QuestionRequest(SnapshotIdentity):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=qa.QUESTION_LIMIT)]
    retrieval_mode: Literal["text", "semantic", "hybrid", "graph"] = "semantic"


class DeepWikiRequest(SnapshotIdentity):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=qa.QUESTION_LIMIT)]


class DeepWikiCall(BaseModel):
    server: str
    tool: str
    arguments: dict[str, str]


class DeepWikiResponse(BaseModel):
    answer: str
    url: str | None = None
    call: DeepWikiCall


class SearchRequest(SnapshotIdentity):
    query: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=qa.QUESTION_LIMIT)]
    mode: Literal["text", "semantic", "hybrid", "graph"] = "semantic"


class ImportRequest(BaseModel):
    url: str = Field(max_length=300)


class AnswerSource(BaseModel):
    path: str
    start_line: int
    end_line: int
    github_url: str
    file_url: str


class TraceItem(BaseModel):
    path: str
    start_line: int
    end_line: int
    file_url: str = ""
    github_url: str = ""
    from_index: bool = True


class TraceStep(BaseModel):
    id: str
    label: str
    status: Literal["running", "done", "skipped", "error"]
    detail: str = ""
    fallback: bool = False
    from_index: bool = False
    items: list[TraceItem] = Field(default_factory=list)
    duration_ms: int | None = None


class QuestionTrace(BaseModel):
    status: Literal["ok", "no_matches", "unverified", "off_topic", "model_unavailable", "error"]
    duration_ms: int = 0
    steps: list[TraceStep] = Field(default_factory=list)


class QuestionResponse(BaseModel):
    answer: str | None = None
    sources: list[AnswerSource] = Field(default_factory=list)
    status: Literal["ok", "no_matches", "unverified", "off_topic"] | None = None
    trace: QuestionTrace | None = None


class HistoryItem(QuestionResponse):
    id: int
    question: str


class MapGroupResponse(BaseModel):
    name: str
    description: str
    sources: list[AnswerSource]


class RepositoryMapResponse(BaseModel):
    groups: list[MapGroupResponse]


class SearchHit(AnswerSource):
    text: str
    fragments: list[tuple[str | None, str]]


class SearchResponse(BaseModel):
    hits: list[SearchHit]
    also_searched: list[str] = []
    semantic_available: bool
    mode_used: str
    fallback: bool


class GuideItemResponse(BaseModel):
    source: AnswerSource
    description: str | None


class GuideResponse(BaseModel):
    entry_points: list[GuideItemResponse]
    central_modules: list[GuideItemResponse]
    reading_order: list[GuideItemResponse]


class ImportNode(BaseModel):
    path: str
    file_url: str
    rank: float
    symbols: list[dependencies.Symbol] = []


class ImportGraphResponse(BaseModel):
    nodes: list[ImportNode]
    edges: list[dependencies.ImportEdge]
    insight_url: str = ""
    block_insight_url: str = ""
    edge_insight_url: str = ""
    link_insight_url: str = ""
    edge_code_url: str = ""
    overview_url: str = ""
    # The reading of the AI, when it is already saved: the graph is then drawn complete at once.
    overview: graph_overview.GraphOverview | None = None


class GraphOverviewResponse(BaseModel):
    available: bool
    reason: str = ""
    overview: graph_overview.GraphOverview | None = None


class EdgeCodeResponse(BaseModel):
    edge: dependencies.ImportEdge
    source_lines: list[str]
    target_lines: list[str]
    definitions: list[dependencies.Definition]
    truncated: bool


class FlowStepResponse(BaseModel):
    index: int
    depth: int
    path: str
    name: str
    kind: str
    start: int
    end: int
    caller: str
    caller_path: str
    call_line: int
    doc: str
    repeated: bool
    url: str
    call_url: str


class FlowEntryResponse(BaseModel):
    id: str
    path: str
    label: str


class ExecutionResponse(BaseModel):
    entries: list[FlowEntryResponse]
    entry: str
    steps: list[FlowStepResponse]
    truncated: bool
    lines_url: str = ""


class SourceLinesResponse(BaseModel):
    path: str
    start: int
    end: int
    lines: list[str]
    truncated: bool


class ProviderChoice(BaseModel):
    provider: Literal["cloud", "local", "claude", "codex", "auto"] | None = None
    thorough: bool | None = None
    local_model: str | None = Field(default=None, max_length=200)


class ServiceRequest(BaseModel):
    base_url: str = Field(max_length=300)
    key: str = Field(default="", max_length=300)
    model: str = Field(default="", max_length=200)


class OptionsRequest(BaseModel):
    provider: Literal["claude", "codex"]
    model: str = Field(max_length=100)
    effort: str = Field(max_length=20)


class LoginRequest(BaseModel):
    provider: Literal["claude", "codex"]


class RouteStepView(route.RouteStep):
    lines: list[str]
    url: str
    takes: list[str]
    users: list[str]


class RouteView(route.RouteContent):
    steps: list[RouteStepView]


class RouteResponse(BaseModel):
    available: bool
    reason: str = ""
    route: RouteView | None = None


# A snapshot has one route; it is kept next to file descriptions under a path no file can have.
ROUTE_KEY = "route:v1"


class FileInsightResponse(BaseModel):
    available: bool
    reason: str = ""
    insight: qa.ModelInsight | None = None


class LinkInsightResponse(BaseModel):
    available: bool
    reason: str | None = None
    insight: qa.ModelLinkInsight | None = None


class BlockInsightResponse(BaseModel):
    available: bool
    reason: str = ""
    insight: qa.ModelBlockInsight | None = None


def build_tree(snapshot: storage.Snapshot) -> Directory:
    root = Directory()
    for path in snapshot.paths:
        *directories, filename = path.split("/")
        parent = root
        for name in directories:
            if name not in parent.folders:
                parent.folders[name] = Directory()
            parent = parent.folders[name]
        parent.files.append((filename, path))
    return root


def python_fragments(source: str) -> Iterator[tuple[str | None, str]]:
    # Tokenize without the lexer's whitespace preprocessing so the displayed lines stay exact.
    for _, token_type, fragment in PythonLexer().get_tokens_unprocessed(source):
        while token_type and token_type not in PYTHON_SYNTAX_CLASSES:
            token_type = token_type.parent
        yield PYTHON_SYNTAX_CLASSES.get(token_type), fragment


def highlighted_lines(request: Request, snapshot: storage.Snapshot, line_count: int) -> tuple[int, int] | None:
    query = request.query_params
    if (
        query.get("repository") != snapshot.repository or query.get("sha") != snapshot.sha
        or snapshot.selected_file is None or query.get("file") != snapshot.selected_file.path
    ):
        return None
    try:
        start = int(query.get("start_line", ""))
        end = int(query.get("end_line", ""))
    except ValueError:
        return None
    return (start, end) if 1 <= start <= end <= line_count else None


def verified_sources(
    citations: list[qa.ModelCitation], by_id: dict[int, storage.SearchChunk], *, repair: bool = False,
) -> list[storage.SourceRange]:
    """Источник принимается, только если его строки лежат в выданном фрагменте.

    repair=True сужает диапазон, который выходит за границы фрагмента на пару строк, до границ фрагмента.
    Диапазон целиком вне фрагмента или неизвестный chunk_id по-прежнему отвергает весь ответ.
    """
    sources = []
    for citation in citations:
        chunk = by_id.get(citation.chunk_id)
        if chunk is None:
            return []
        start, end = citation.start_line, citation.end_line
        if repair and start <= end:
            start, end = max(start, chunk.start_line), min(end, chunk.end_line)
        if not chunk.start_line <= start <= end <= chunk.end_line:
            return []
        sources.append(storage.SourceRange(chunk.path, start, end))
    return list(dict.fromkeys(sources))


def source_links(
    request: Request, snapshot: SnapshotIdentity, ranges: list[storage.SourceRange],
) -> list[AnswerSource]:
    sources = []
    index_url = request.url_for("index")
    for source in ranges:
        path, start, end = source.path, source.start_line, source.end_line
        file_url = index_url.include_query_params(
            file=path, repository=snapshot.repository, sha=snapshot.sha, start_line=start, end_line=end,
        )
        sources.append(AnswerSource(
            path=path,
            start_line=start,
            end_line=end,
            github_url=repository.file_url(snapshot.repository, snapshot.sha, path, (start, end)),
            file_url=str(file_url),
        ))
    return sources


@contextmanager
def snapshot_errors() -> Iterator[None]:
    try:
        yield
    except storage.StaleSnapshot as error:
        raise HTTPException(409, "Снимок изменился. Обновите страницу.") from error
    except qa.ModelUnavailable as error:
        raise HTTPException(
            503, error.reason or "Модель недоступна. Проверьте её настройки или переключитесь на другую модель.",
        ) from error
    except qa.InvalidModelResponse as error:
        raise HTTPException(502, "Модель вернула ответ в неожиданном формате. Повторите запрос.") from error
    except (sqlite3.Error, ValidationError) as error:
        raise HTTPException(503, "Не удалось получить или сохранить результат в SQLite. Повторите запрос.") from error


SEARCH_EXPANSION_TIMEOUT = 20
PLANNED_CHUNK_LIMIT = 10
PLANNED_PATH_CHUNKS = 3
DETAILED_CHUNK_LIMIT = 16
DETAILED_PATH_CHUNKS = 4
# Characters of code: fragments chosen for the question are longer than the openings of files, so their number alone is no limit.
PLANNED_CODE_SIZE = 8000
DETAILED_CODE_SIZE = 12500
NEIGHBOR_FILES = 5
NEIGHBOR_CHUNKS = 2
HISTORY_TURNS = 3
HISTORY_ANSWER_LIMIT = 400
SHORT_QUESTION_WORDS = 4
LINK_LIMIT = 14


def recent_dialogue(database: Path, question: QuestionRequest) -> list[dict]:
    """Последние пары «вопрос — ответ» этого снимка: нужны, чтобы понять «а дальше»."""
    entries = storage.question_history(database, question.repository, question.sha)
    turns = [entry for entry in entries if entry.answer and entry.answer != qa.OFF_TOPIC_ANSWER][-HISTORY_TURNS:]
    return [{"question": entry.question, "answer": entry.answer[:HISTORY_ANSWER_LIMIT]} for entry in turns]


def search_text(question: str, dialogue: list[dict]) -> str:
    """Короткий вопрос без существительных ищется вместе с предыдущим вопросом."""
    if dialogue and len(question.split()) <= SHORT_QUESTION_WORDS:
        return f"{dialogue[-1]['question']} {question}"
    return question


def planned_chunks(database, question, found, dialogue=None):
    detailed = qa.detailed_answers()
    limit = DETAILED_CHUNK_LIMIT if detailed else PLANNED_CHUNK_LIMIT
    per_path = DETAILED_PATH_CHUNKS if detailed else PLANNED_PATH_CHUNKS
    paths = storage.snapshot_paths(database, question.repository, question.sha)
    previous = dialogue[-1]["question"] if dialogue else None
    try:
        plan = qa.plan_search(question.question, paths, previous) if previous else qa.plan_search(question.question, paths)
    except (qa.ModelUnavailable, qa.InvalidModelResponse):
        return found
    if plan.off_topic:
        return None
    known = set(paths)
    chosen = [path for path in dict.fromkeys(plan.paths) if path in known]
    subject = qa.search_query(search_text(question.question, dialogue or []), plan.keywords)
    by_path = storage.chunks_for_paths(database, question.repository, question.sha, chosen, per_path, subject)
    words = qa.search_query(" ".join(plan.keywords))
    by_words = (
        storage.search_snapshot(database, question.repository, question.sha, words, limit=4, include_bases=False)
        if words else []
    )
    neighbors = neighbor_chunks(database, question, chosen, subject) if detailed else []
    chunks = list(dict.fromkeys([*found[:3], *by_path, *neighbors, *by_words, *found[3:]]))[:limit]
    sizes = accumulate(len(chunk.text) for chunk in chunks)
    room = DETAILED_CODE_SIZE if detailed else PLANNED_CODE_SIZE
    return [chunk for index, (chunk, size) in enumerate(zip(chunks, sizes)) if size <= room or index == 0]


def neighbor_chunks(database, question, chosen, subject):
    """Фрагменты файлов, которые выбранные файлы импортируют (на два шага вглубь): по ним видно, как работа передаётся дальше."""
    if not chosen:
        return []
    files = storage.snapshot_python_files(database, question.repository, question.sha)
    edges = dependencies.import_edges(files)
    targets = []
    frontier = chosen[:2]
    for _ in range(2):
        following = []
        for path in frontier:
            for edge in sorted((edge for edge in edges if edge.source == path), key=lambda edge: edge.lines[0]):
                if edge.target not in chosen and edge.target not in targets:
                    targets.append(edge.target)
                    following.append(edge.target)
        frontier = following
    return storage.chunks_for_paths(
        database, question.repository, question.sha, targets[:NEIGHBOR_FILES], NEIGHBOR_CHUNKS, subject,
    )


def merge_overlaps(chunks: list[storage.SearchChunk]) -> list[storage.SearchChunk]:
    """Склеивает пересекающиеся окна одного файла: модель видит каждую строку один раз и код без разрыва.

    Склеенный фрагмент получает id и место самого важного из своих окон.
    """
    order = {chunk.id: index for index, chunk in enumerate(chunks)}
    merged: list[storage.SearchChunk] = []
    for chunk in sorted(chunks, key=lambda item: (item.path, item.start_line)):
        last = merged[-1] if merged else None
        if last is None or last.path != chunk.path or chunk.start_line > last.end_line:
            merged.append(chunk)
            continue
        new_lines = chunk.text.split("\n")[last.end_line - chunk.start_line + 1:]
        merged[-1] = storage.SearchChunk(
            min(last.id, chunk.id, key=order.__getitem__), last.path, last.start_line,
            max(last.end_line, chunk.end_line), "\n".join([last.text, *new_lines]),
        )
    return sorted(merged, key=lambda chunk: order[chunk.id])


def import_links(database, question, chunks):
    """Связи между файлами найденных фрагментов: помогают модели расставить порядок шагов."""
    present = {chunk.path for chunk in chunks}
    files = storage.snapshot_python_files(database, question.repository, question.sha)
    links = []
    for edge in dependencies.import_edges(files):
        if edge.source in present and edge.target in present:
            calls = [f"{use.owner} → {use.name} (стр. {use.line})" for use in edge.uses[:4]]
            links.append({"from": edge.source, "to": edge.target, "names": edge.names[:6], "calls": calls})
    return links[:LINK_LIMIT]


def plural_fragments(count: int) -> str:
    mod10, mod100 = count % 10, count % 100
    if mod10 == 1 and mod100 != 11:
        word = "фрагмент"
    elif 2 <= mod10 <= 4 and not 12 <= mod100 <= 14:
        word = "фрагмента"
    else:
        word = "фрагментов"
    return f"{count} {word}"


def context_step_label(chunks: list[storage.SearchChunk]) -> str:
    names = list(dict.fromkeys(chunk.path.rsplit("/", 1)[-1] for chunk in chunks))
    if not names:
        return "Контекст пуст"
    if len(names) == 1:
        return f"В контекст добавлен {names[0]}"
    if len(names) <= 3:
        return f"В контекст добавлены {', '.join(names)}"
    return f"В контекст добавлены {', '.join(names[:3])} и ещё {len(names) - 3}"


def trace_items_from_chunks(
    request: Request, snapshot: SnapshotIdentity, chunks: list[storage.SearchChunk], *, from_index: bool = True,
) -> list[TraceItem]:
    ranges = [storage.SourceRange(chunk.path, chunk.start_line, chunk.end_line) for chunk in chunks]
    return [
        TraceItem(
            path=source.path, start_line=source.start_line, end_line=source.end_line,
            file_url=source.file_url, github_url=source.github_url, from_index=from_index,
        )
        for source in source_links(request, snapshot, ranges)
    ]


def hydrate_trace(request: Request, snapshot: SnapshotIdentity, raw_trace: str | None) -> QuestionTrace | None:
    if not raw_trace:
        return None
    try:
        trace = QuestionTrace.model_validate_json(raw_trace)
    except ValidationError:
        return None
    for step in trace.steps:
        if step.items:
            ranges = [storage.SourceRange(item.path, item.start_line, item.end_line) for item in step.items]
            links = source_links(request, snapshot, ranges)
            step.items = [
                item.model_copy(update={"file_url": link.file_url, "github_url": link.github_url})
                for item, link in zip(step.items, links, strict=True)
            ]
    return trace


EXPLICIT_CODE_REF = re.compile(r"([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8}):(\d+)(?:[–-](\d+))?")


def referenced_chunks(database: Path, question: QuestionRequest) -> list[storage.SearchChunk]:
    """Если в вопросе указана ссылка вида path:15–28, подтягиваем точные чанки из индекса без копирования кода в промпт."""
    matches = EXPLICIT_CODE_REF.findall(question.question)
    if not matches:
        return []
    known = set(storage.snapshot_paths(database, question.repository, question.sha))
    focused: list[storage.SearchChunk] = []
    for path, raw_start, raw_end in matches[:3]:
        if path not in known:
            continue
        start = int(raw_start)
        end = int(raw_end) if raw_end else start
        focused.extend(storage.chunks_for_range(database, question.repository, question.sha, path, start, end))
    return list(dict.fromkeys(focused))


def question_steps(
    request: Request, question: QuestionRequest, database: Path, *, state: dict | None = None,
) -> Iterator[tuple[str, object] | QuestionResponse]:
    started = time.monotonic()
    steps: list[TraceStep] = []
    if state is not None:
        state["started"] = started
        state["steps"] = steps

    def record(step: TraceStep) -> tuple[str, TraceStep]:
        for index, existing in enumerate(steps):
            if existing.id == step.id:
                steps[index] = step
                break
        else:
            steps.append(step)
        return ("step", step)

    answer = None
    sources = []
    status: Literal["ok", "no_matches", "unverified", "off_topic"] = "no_matches"
    with snapshot_errors():
        yield ("stage", "searching")
        search_started = time.monotonic()
        yield record(TraceStep(id="search", label="Поиск по коду", status="running"))
        detailed = qa.detailed_answers()
        dialogue = recent_dialogue(database, question) if detailed else []
        retrieval = search.retrieve(
            database, question.repository, question.sha, search_text(question.question, dialogue),
            mode=question.retrieval_mode,
        )
        focused = referenced_chunks(database, question)
        chunks = list(dict.fromkeys([*focused, *retrieval.hits]))[:storage.SEARCH_LIMIT]
        planning = qa.planning_enabled()
        search_elapsed = int((time.monotonic() - search_started) * 1000)
        search_details = []
        if retrieval.fallback:
            search_details.append("поиск по словам (fallback)")
        search_details.append("из индекса")
        if not chunks and not planning:
            search_details.append("модель не вызывалась")
        search_label = (
            f"Поиск по коду — найдено {plural_fragments(len(chunks))}"
            if chunks else "Поиск по коду — совпадений не найдено"
        )
        yield record(TraceStep(
            id="search", label=search_label, status="done", detail=" · ".join(search_details),
            fallback=retrieval.fallback, from_index=True, duration_ms=search_elapsed,
        ))

        off_topic = False
        if planning:
            plan_started = time.monotonic()
            yield record(TraceStep(id="planning", label="Уточняю поиск по файлам", status="running"))
            planned = planned_chunks(database, question, chunks, dialogue)
            off_topic = planned is None
            limit = DETAILED_CHUNK_LIMIT if detailed else PLANNED_CHUNK_LIMIT
            chunks = [] if off_topic else list(dict.fromkeys([*focused, *(planned or [])]))[:limit]
            plan_elapsed = int((time.monotonic() - plan_started) * 1000)
            if off_topic:
                yield record(TraceStep(
                    id="planning", label="Вопрос вне темы репозитория", status="done",
                    detail="генерация ответа не требуется", duration_ms=plan_elapsed,
                ))
            else:
                plan_label = (
                    f"Уточнён поиск — отобрано {plural_fragments(len(chunks))}"
                    if chunks else "Уточнён поиск — совпадений не найдено"
                )
                yield record(TraceStep(
                    id="planning", label=plan_label, status="done",
                    detail="из индекса" if chunks else "модель не вызывалась",
                    from_index=bool(chunks), duration_ms=plan_elapsed,
                ))

        if chunks:
            items = trace_items_from_chunks(request, question, chunks, from_index=True)
            yield record(TraceStep(
                id="context", label=context_step_label(chunks), status="done",
                detail=f"{plural_fragments(len(chunks))} из индекса", from_index=True, items=items,
            ))
            yield ("stage", "generating")
            gen_started = time.monotonic()
            yield record(TraceStep(id="generating", label="Готовлю ответ", status="running"))
            chunks = merge_overlaps(chunks)
            if detailed:
                links = import_links(database, question, chunks)
                result = qa.ask_ollama(question.question, chunks, history=dialogue, links=links)
            else:
                result = qa.ask_ollama(question.question, chunks)
            gen_elapsed = int((time.monotonic() - gen_started) * 1000)
            yield record(TraceStep(id="generating", label="Ответ подготовлен", status="done", duration_ms=gen_elapsed))

            yield ("stage", "verifying")
            ver_started = time.monotonic()
            yield record(TraceStep(id="verifying", label="Проверяю ссылки на строки", status="running"))
            off_topic = result is not None and result.off_topic
            if result is not None and not off_topic and result.answer and result.answer.strip():
                sources = verified_sources(result.citations, {chunk.id: chunk for chunk in chunks}, repair=detailed)
                if sources:
                    answer = qa.answer_text(result.answer, result.citations)
            ver_elapsed = int((time.monotonic() - ver_started) * 1000)
            if off_topic:
                status = "off_topic"
                yield record(TraceStep(
                    id="verifying", label="Вопрос вне темы репозитория", status="done", duration_ms=ver_elapsed,
                ))
            elif answer and sources:
                status = "ok"
                yield record(TraceStep(
                    id="verifying", label=f"Проверены ссылки на строки — {len(sources)}", status="done",
                    duration_ms=ver_elapsed,
                ))
            else:
                status = "unverified"
                yield record(TraceStep(
                    id="verifying", label="Ссылки на строки не подтверждены", status="done",
                    detail="ответ не прошёл проверку источников", duration_ms=ver_elapsed,
                ))
        if off_topic:
            answer, sources, status = qa.OFF_TOPIC_ANSWER, [], "off_topic"
        trace = QuestionTrace(
            status=status, duration_ms=int((time.monotonic() - started) * 1000), steps=steps,
        )
        storage.save_question(
            database, question.repository, question.sha, question.question, answer, sources,
            trace=trace.model_dump_json(),
        )
    yield QuestionResponse(
        answer=answer, sources=source_links(request, question, sources), status=status, trace=trace,
    )


def answer_question(request: Request, question: QuestionRequest, database: Path) -> QuestionResponse:
    return next(step for step in question_steps(request, question, database) if isinstance(step, QuestionResponse))


def question_stream(request: Request, question: QuestionRequest, database: Path) -> Iterator[str]:
    def event(kind: str, data: dict) -> str:
        return f"event: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

    state: dict = {"started": time.monotonic(), "steps": []}
    try:
        for item in question_steps(request, question, database, state=state):
            if isinstance(item, QuestionResponse):
                yield event("done", item.model_dump())
            else:
                kind, payload = item
                if kind == "stage":
                    yield event("stage", {"stage": payload})
                elif kind == "step":
                    yield event("step", {"step": payload.model_dump()})
    except HTTPException as error:
        steps: list[TraceStep] = list(state["steps"])
        for index, step in enumerate(steps):
            if step.status == "running":
                steps[index] = step.model_copy(update={"status": "error", "detail": str(error.detail)})
        code = {503: "model_unavailable", 502: "invalid_response", 409: "stale"}.get(error.status_code, "error")
        error_trace = QuestionTrace(
            status="model_unavailable" if code == "model_unavailable" else "error",
            duration_ms=int((time.monotonic() - state["started"]) * 1000),
            steps=steps,
        )
        yield event("error", {"message": error.detail, "code": code, "trace": error_trace.model_dump()})


def build_repository_map(database: Path, snapshot: SnapshotIdentity, *, fresh: bool = False) -> list[storage.MapGroup]:
    existing = None if fresh else storage.saved_map(database, snapshot.repository, snapshot.sha)
    if existing is not None:
        return existing
    chunks = storage.map_chunks(database, snapshot.repository, snapshot.sha)
    if not chunks:
        raise HTTPException(422, "В снимке нет фрагментов, по которым можно построить карту.")
    result = qa.map_ollama(chunks)
    by_id = {chunk.id: chunk for chunk in chunks}
    groups = []
    for group in result.groups:
        sources = verified_sources(group.citations, by_id)
        if not sources:
            raise HTTPException(502, "Не удалось проверить источники карты. Повторите построение.")
        groups.append(storage.MapGroup(group.name, group.description, sources))
    return storage.save_map(database, snapshot.repository, snapshot.sha, groups, replace=fresh)


def map_response(
    request: Request, snapshot: SnapshotIdentity, groups: list[storage.MapGroup],
) -> RepositoryMapResponse:
    return RepositoryMapResponse(groups=[
        MapGroupResponse(
            name=group.name, description=group.description, sources=source_links(request, snapshot, group.sources),
        )
        for group in groups
    ])


def guide_items(
    request: Request, snapshot: SnapshotIdentity, items: list[guide.GuideItem],
) -> list[GuideItemResponse]:
    ranges = [storage.SourceRange(item.path, item.start_line, item.end_line) for item in items]
    return [GuideItemResponse(source=source, description=item.description)
            for item, source in zip(items, source_links(request, snapshot, ranges), strict=True)]


def deepwiki_answer(payload: DeepWikiRequest, database: Path) -> DeepWikiResponse:
    """Вопрос о репозитории снимка уходит на MCP-сервер DeepWiki; ответ не проверяется и не сохраняется в истории."""
    with snapshot_errors():
        paths = storage.snapshot_paths(database, payload.repository, payload.sha)
    if qa.planning_enabled() and not qa.provider_problem():
        # Посторонний вопрос не уходит наружу. Если своя модель не ответила, DeepWiki спрашивают как есть.
        with suppress(qa.ModelUnavailable, qa.InvalidModelResponse):
            if qa.plan_search(payload.question, paths).off_topic:
                raise HTTPException(422, qa.OFF_TOPIC_ANSWER)
    try:
        answer = deepwiki.ask(payload.repository, payload.question)
    except deepwiki.DeepWikiUnavailable as error:
        raise HTTPException(502, str(error)) from error
    return DeepWikiResponse(
        answer=answer.text, url=answer.url,
        call=DeepWikiCall(server=answer.server, tool=answer.tool, arguments=answer.arguments),
    )


_asking: WeakValueDictionary[tuple[str, ...], Lock] = WeakValueDictionary()
_asking_guard = Lock()


def asking(*key: str) -> Lock:
    """Общий замок одинаковых запросов: второй ждёт первого и берёт его ответ, а не спрашивает модель сам."""
    with _asking_guard:
        lock = _asking.get(key)
        if lock is None:
            lock = _asking[key] = Lock()
        return lock


def insight_answer(
    database: Path, snapshot: SnapshotIdentity, request: Request, response: Response, answer_type: type[BaseModel],
    model: type[BaseModel], prepare: Callable[[], tuple[str, Callable[[], BaseModel]]],
):
    """Общий порядок всех объяснений ИИ: проверить модель, взять сохранённое, иначе спросить и сохранить.

    prepare возвращает место объяснения в кэше и функцию, которая спрашивает модель, если там пусто.
    POST спрашивает модель заново; прежнее объяснение заменяется, только если она ответила.
    """
    response.headers["Cache-Control"] = "no-store"
    if problem := qa.provider_problem():
        return answer_type(available=False, reason=f"Описание от ИИ недоступно. {problem}")
    with snapshot_errors():
        key, ask = prepare()
        fresh = request.method == "POST"
        # The page cancels a request when another file is chosen, but the model still answers it: that answer is not wasted.
        with asking(str(database), snapshot.repository, snapshot.sha, key):
            saved = None if fresh else storage.saved_insight(database, snapshot.repository, snapshot.sha, key)
            if saved is not None:
                return answer_type(available=True, insight=model.model_validate_json(saved))
            with qa.reuse_answers(database, snapshot.repository, fresh=fresh):
                insight = ask()
            storage.save_insight(database, snapshot.repository, snapshot.sha, key, insight.model_dump_json())
            return answer_type(available=True, insight=insight)


def block_key(kind: str, name: str, blocks: list[graph_overview.FileGroup]) -> str:
    """Место объяснения в кэше зависит и от состава блоков: после нового разбиения старый текст не покажется."""
    content = json.dumps([[block.name, sorted(block.paths)] for block in blocks], ensure_ascii=False)
    return f"{kind}:{name}:{sha256(content.encode('utf-8')).hexdigest()[:12]}"


def saved_blocks(database: Path, snapshot: SnapshotIdentity) -> graph_overview.GraphOverview | None:
    overview = storage.saved_graph_overview(database, snapshot.repository, snapshot.sha)
    return graph_overview.GraphOverview.model_validate_json(overview) if overview is not None else None


def route_response(request: Request, snapshot: SnapshotIdentity, database: Path, *, fresh: bool) -> RouteResponse:
    """Маршрут по проекту: сохранённый или составленный заново. Код шагов всегда берётся из снимка."""
    identity = (database, snapshot.repository, snapshot.sha)
    with snapshot_errors():
        saved = None if fresh else storage.saved_insight(*identity, ROUTE_KEY)
        if saved is None and (problem := qa.provider_problem()):
            return RouteResponse(available=False, reason=problem)
        files = storage.snapshot_python_files(*identity)
        if saved is None:
            if not files:
                return RouteResponse(available=False, reason="В снимке нет Python-файлов: проходить по коду нечего.")
            with asking(str(database), snapshot.repository, snapshot.sha, ROUTE_KEY):
                saved = None if fresh else storage.saved_insight(*identity, ROUTE_KEY)
                if saved is None:
                    content = route.build(snapshot.repository, snapshot.sha, storage.snapshot_readme(*identity), files)
                    storage.save_insight(*identity, ROUTE_KEY, content.model_dump_json())
        if saved is not None:
            content = route.RouteContent.model_validate_json(saved)

    by_path = {file.path: file for file in files}
    edges = dependencies.import_edges(files)
    index_url = request.url_for("index")
    steps = [
        RouteStepView(
            **step.model_dump(),
            lines=dependencies.clipped_lines(by_path[step.path])[0][step.start - 1:step.end],
            url=str(index_url.include_query_params(
                file=step.path, repository=snapshot.repository, sha=snapshot.sha,
                start_line=step.start, end_line=step.end,
            )),
            takes=sorted(edge.target for edge in edges if edge.source == step.path),
            users=sorted(edge.source for edge in edges if edge.target == step.path),
        )
        for step in content.steps
    ]
    return RouteResponse(available=True, route=RouteView(**content.model_dump(exclude={"steps"}), steps=steps))


def own_host(host: str) -> bool:
    """Чужой сайт может направить своё имя на 127.0.0.1 и читать ответы CodeMap из браузера (DNS rebinding).

    Поэтому имя с точкой из интернета не принимается; IP-адрес, localhost и имя компьютера без точки так подделать нельзя.
    """
    try:
        name = (urlsplit(f"//{host}").hostname or "").rstrip(".")
        return "." not in name or name.endswith(".localhost") or bool(ip_address(name))
    except ValueError:
        return False


class OwnHost:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and not own_host(Headers(scope=scope).get("host", "")):
            return await Response("Неизвестный адрес сайта.", 400)(scope, receive, send)
        await self.app(scope, receive, send)


def create_app(database: Path = DEFAULT_DATABASE) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI):
        await run_in_threadpool(storage.initialize, database)
        qa.choose_provider(await run_in_threadpool(storage.app_setting, database, "llm_provider"))
        for name in qa.PROVIDERS:
            saved = await run_in_threadpool(storage.app_setting, database, f"llm_thorough_{name}")
            qa.choose_thorough(name, None if saved is None else saved == "1")
        for name in qa.SUBSCRIPTIONS:
            saved = await run_in_threadpool(storage.app_setting, database, f"llm_options_{name}")
            if saved:
                subscription.choose(name, *saved.split(" ", 1))
        qa.count_usage(database)
        jobs = application.state.import_jobs = import_jobs.ImportJobs(database)
        try:
            yield
        finally:
            qa.count_usage(None)
            await run_in_threadpool(jobs.close)
            await run_in_threadpool(subscription.close)

    app = FastAPI(title="CodeMap", lifespan=lifespan)

    app.add_middleware(OwnHost)
    static_files = PACKAGE / "static"
    asset_revision = sha256(b"".join(
        asset.read_bytes() for asset in sorted(static_files.iterdir()) if asset.suffix in {".css", ".js", ".mjs"}
    )).hexdigest()[:12]
    app.mount("/static", StaticFiles(directory=static_files), name="static")
    templates = Jinja2Templates(directory=PACKAGE / "templates")

    def workspace_context(request: Request, *, url: str = "", message: str = "") -> dict:
        query = request.query_params
        requested_path = query.get("file")
        # ?start=1 is the start page: the open repository stays as it is, it is only not shown.
        snapshot = None if "start" in query else storage.active_snapshot(database, requested_path)
        if ("repository" in query or "sha" in query) and (
            snapshot is None or query.get("repository") != snapshot.repository or query.get("sha") != snapshot.sha
        ):
            raise HTTPException(409, "Снимок изменился. Обновите страницу.")
        selected_file = snapshot.selected_file if snapshot else None
        import_action = request.url_for("import_snapshot")
        mobile_view = "tree"
        source_text = ""
        source_fragments = None
        line_numbers = ""
        selected_lines = None
        github_url = None
        if selected_file:
            source_text = selected_file.text.replace("\r\n", "\n").replace("\r", "\n")
            if source_text:
                line_count = len(storage.physical_lines(source_text))
                line_numbers = "\n".join(map(str, range(1, line_count + 1)))
                selected_lines = highlighted_lines(request, snapshot, line_count)
                if selected_file.path.lower().endswith(".py"):
                    source_fragments = list(python_fragments(source_text))
            github_url = repository.file_url(snapshot.repository, snapshot.sha, selected_file.path, selected_lines)
            if requested_path == selected_file.path:
                mobile_view = "tree" if request.query_params.get("view") == "tree" else "file"
                import_action = import_action.include_query_params(file=selected_file.path, view=mobile_view)
        tree = build_tree(snapshot) if snapshot else None
        catalog = storage.list_snapshots(database)
        snapshot_data = {"repository": snapshot.repository, "sha": snapshot.sha, "paths": snapshot.paths} if snapshot else None
        view = {
            "snapshot": snapshot_data,
            "tree": tree,
            "selected": {"path": selected_file.path, "fragments": source_fragments or [[None, source_text]],
                         "numbers": line_numbers, "range": selected_lines, "github_url": github_url} if selected_file else None,
            "mobileView": mobile_view,
            "catalog": catalog,
            "limits": {"files": repository.MAX_FILES, "bytes": repository.MAX_BYTES, "lines": repository.MAX_LINES},
            "initialImport": {"url": url, "message": message},
            "urls": {
                "index": str(request.url_for("index")), "workspace": str(request.url_for("workspace_view")),
                "jobs": str(request.url_for("start_background_import")),
                "open": str(request.url_for("open_snapshot_json")),
                "remove": str(request.url_for("delete_saved_snapshot")),
                "ask": str(request.url_for("stream_question")), "history": str(request.url_for("get_question_history")),
                "map": str(request.url_for("get_repository_map")), "guide": str(request.url_for("get_guide")),
                "search": str(request.url_for("search_snapshot")), "graph": str(request.url_for("get_import_graph")),
                "overview": str(request.url_for("get_graph_overview")),
                "flow": str(request.url_for("get_execution")),
                "route": str(request.url_for("get_route")),
                "deepwiki": str(request.url_for("ask_deepwiki")),
                "llm": str(request.url_for("get_llm_status")),
                "llmLogin": str(request.url_for("start_llm_login")),
                "llmOptions": str(request.url_for("set_llm_options")),
                "llmService": str(request.url_for("connect_llm_service")),
                "llmModels": str(request.url_for("list_service_models")),
                "graphModule": str(request.url_for("static", path="import-graph.mjs").include_query_params(v=asset_revision)),
            },
        }
        return {
                "workspace_data": jsonable_encoder(view),
                "snapshot": snapshot,
                "asset_revision": asset_revision,
                "tree": tree,
                "selected_file": selected_file,
                "source_text": source_text,
                "source_fragments": source_fragments,
                "line_numbers": line_numbers,
                "selected_lines": selected_lines,
                "github_url": github_url,
                "mobile_view": mobile_view,
                "index_url": request.url_for("index"),
                "import_action": import_action,
                "start_import_url": request.url_for("start_background_import"),
                "open_snapshot_url": request.url_for("open_snapshot"),
                "catalog": catalog,
                "question_action": request.url_for("question"),
                "question_stream_url": request.url_for("stream_question"),
                "history_url": request.url_for("get_question_history"),
                "map_url": request.url_for("get_repository_map"),
                "graph_url": request.url_for("get_import_graph"),
                "search_url": request.url_for("search_snapshot"),
                "guide_url": request.url_for("get_guide"),
                "semantic_enabled": bool(os.getenv("CODEMAP_EMBEDDING_MODEL", "").strip()),
                "url": url,
                "message": message,
                "max_files": repository.MAX_FILES,
                "max_size_mib": repository.MAX_BYTES // 1_000_000,
                "max_lines": repository.MAX_LINES,
        }

    def render(request: Request, *, url: str = "", message: str = "", status: int = 200):
        return templates.TemplateResponse(
            request=request,
            name="index.html",
            context=workspace_context(request, url=url, message=message),
            status_code=status,
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/", response_class=HTMLResponse)
    def index(request: Request):
        return render(request)

    @app.get("/workspace")
    def workspace_view(request: Request, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        return workspace_context(request)["workspace_data"]

    @app.post("/question", response_model=QuestionResponse)
    async def question(request: Request, payload: QuestionRequest) -> QuestionResponse:
        return await run_in_threadpool(answer_question, request, payload, database)

    @app.post("/question/stream", response_class=StreamingResponse)
    def stream_question(request: Request, payload: QuestionRequest) -> StreamingResponse:
        return StreamingResponse(
            question_stream(request, payload, database), media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @app.post("/question/deepwiki", response_model=DeepWikiResponse)
    async def ask_deepwiki(payload: DeepWikiRequest) -> DeepWikiResponse:
        return await run_in_threadpool(deepwiki_answer, payload, database)

    @app.get("/question/history", response_model=list[HistoryItem])
    def get_question_history(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> list[HistoryItem]:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            entries = storage.question_history(database, snapshot.repository, snapshot.sha)
        items = []
        for entry in entries:
            trace = hydrate_trace(request, snapshot, entry.trace)
            status = trace.status if trace and trace.status in {"ok", "no_matches", "unverified", "off_topic"} else None
            items.append(HistoryItem(
                id=entry.id, question=entry.question, answer=entry.answer,
                sources=source_links(request, snapshot, entry.sources),
                status=status, trace=trace,
            ))
        return items

    keyword_cache: dict[tuple, list[str]] = {}

    def model_keywords(query: SearchRequest) -> list[str]:
        """Русский запрос модель переводит в слова, которые стоят в коде («датакласс» -> dataclass). Сбой не мешает поиску."""
        if not re.search(r"[а-яё]", query.query.casefold()) or qa.provider_problem() or not qa.planning_enabled():
            return []
        key = (query.repository, query.sha, query.query.casefold(), qa.provider())
        if key not in keyword_cache:
            try:
                paths = storage.snapshot_paths(database, query.repository, query.sha)
                keyword_cache[key] = qa.plan_search(query.query, paths, timeout=SEARCH_EXPANSION_TIMEOUT).keywords
            except (qa.ModelUnavailable, qa.InvalidModelResponse):
                return []
            if len(keyword_cache) > 200:
                keyword_cache.pop(next(iter(keyword_cache)))
        return keyword_cache[key]

    @app.get("/search", response_model=SearchResponse)
    def search_snapshot(
        request: Request, response: Response, query: Annotated[SearchRequest, Query()],
    ) -> SearchResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            # The search by meaning does not use extra words, so the model is asked for them only when that search has failed.
            extra = [] if query.mode == "semantic" else model_keywords(query)
            retrieval = search.retrieve(database, query.repository, query.sha, query.query, mode=query.mode, extra=extra)
            if retrieval.fallback and not extra and (extra := model_keywords(query)):
                hits = search.find(database, query.repository, query.sha, query.query, extra=extra)
                retrieval = search.Retrieval(hits, "text", fallback=True)
            chunks = retrieval.hits
            storage.check_snapshot(database, query.repository, query.sha)
        ranges = [storage.SourceRange(chunk.path, chunk.start_line, chunk.end_line) for chunk in chunks]
        sources = source_links(request, query, ranges)
        return SearchResponse(
            hits=[SearchHit(**source.model_dump(), text=chunk.text, fragments=(
                list(python_fragments(chunk.text)) if chunk.path.lower().endswith(".py") else [(None, chunk.text)]
            ))
                  for source, chunk in zip(sources, chunks, strict=True)],
            semantic_available=bool(os.getenv("CODEMAP_EMBEDDING_MODEL", "").strip()),
            mode_used=retrieval.mode_used, fallback=retrieval.fallback, also_searched=qa.clean_terms(extra),
        )

    @app.get("/guide", response_model=GuideResponse)
    def get_guide(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> GuideResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
        result = guide.build_guide(files, dependencies.import_edges(files))
        return GuideResponse(
            entry_points=guide_items(request, snapshot, result.entry_points),
            central_modules=guide_items(request, snapshot, result.central_modules),
            reading_order=guide_items(request, snapshot, result.reading_order),
        )

    @app.get("/map", response_model=RepositoryMapResponse)
    def get_repository_map(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> RepositoryMapResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            groups = storage.saved_map(database, snapshot.repository, snapshot.sha)
        return map_response(request, snapshot, groups or [])

    @app.post("/map", response_model=RepositoryMapResponse)
    def generate_repository_map(
        request: Request, snapshot: SnapshotIdentity, fresh: bool = False,
    ) -> RepositoryMapResponse:
        with snapshot_errors(), asking(str(database), snapshot.repository, snapshot.sha, "map"):
            groups = build_repository_map(database, snapshot, fresh=fresh)
        return map_response(request, snapshot, groups)

    @app.get("/map/import-graph", response_model=ImportGraphResponse)
    def get_import_graph(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> ImportGraphResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
            saved = storage.saved_graph_overview(database, snapshot.repository, snapshot.sha)
        index_url = request.url_for("index")
        edges = dependencies.import_edges(files)
        outgoing = {file.path: set() for file in files}
        for edge in edges:
            outgoing[edge.source].add(edge.target)
        ranks = dependencies.pagerank(outgoing)
        overview = graph_overview.GraphOverview.model_validate_json(saved) if saved is not None else None
        # A reading made for an older set of questions is not sent: the page asks for it, and the AI reads the project again.
        if overview is not None and overview.version < graph_overview.OVERVIEW_VERSION and not qa.provider_problem():
            overview = None
        return ImportGraphResponse(
            nodes=[
                ImportNode(path=file.path, file_url=str(index_url.include_query_params(
                    file=file.path, repository=snapshot.repository, sha=snapshot.sha,
                )), rank=ranks[file.path],
                           symbols=dependencies.top_level_symbols(file))
                for file in files
            ],
            edges=edges,
            insight_url=str(request.url_for("get_file_insight").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            block_insight_url=str(request.url_for("get_block_insight").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            edge_insight_url=str(request.url_for("get_edge_insight").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            link_insight_url=str(request.url_for("get_link_insight").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            edge_code_url=str(request.url_for("get_edge_code").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            overview_url=str(request.url_for("get_graph_overview").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
            overview=overview,
        )

    @app.get("/map/graph-overview", response_model=GraphOverviewResponse)
    def get_graph_overview(
        response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> GraphOverviewResponse:
        """Названия, роли, группы и порядок чтения для графа: их определяет ИИ, результат сохраняется."""
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors(), asking(str(database), snapshot.repository, snapshot.sha, "graph-overview"):
            saved = storage.saved_graph_overview(database, snapshot.repository, snapshot.sha)
            old = graph_overview.GraphOverview.model_validate_json(saved) if saved is not None else None
            if old is not None and old.version >= graph_overview.OVERVIEW_VERSION:
                return GraphOverviewResponse(available=True, overview=old)
            if problem := qa.provider_problem():
                if old is not None:
                    return GraphOverviewResponse(available=True, overview=old)
                return GraphOverviewResponse(
                    available=False, reason=f"Названия и группы от ИИ недоступны. {problem}",
                )
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
            try:
                with qa.reuse_answers(database, snapshot.repository):
                    result = graph_overview.build_overview(files, dependencies.import_edges(files))
            except (qa.ModelUnavailable, qa.InvalidModelResponse):
                if old is None:
                    raise
                return GraphOverviewResponse(available=True, overview=old) # better the former reading than none
            storage.save_graph_overview(database, snapshot.repository, snapshot.sha, result.model_dump_json())
            return GraphOverviewResponse(available=True, overview=result)

    @app.get("/map/execution", response_model=ExecutionResponse)
    def get_execution(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        entry: Annotated[str, Query(max_length=400)] = "",
    ) -> ExecutionResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
        bindings: dict[str, dict[str, tuple[str, str | None]]] = {}
        dependencies.import_edges(files, bindings)
        result = execution.execution(files, bindings, entry)
        index_url = request.url_for("index")

        def link(path: str, start: int, end: int) -> str:
            return str(index_url.include_query_params(
                file=path, repository=snapshot.repository, sha=snapshot.sha, start_line=start, end_line=end,
            ))

        return ExecutionResponse(
            entries=[FlowEntryResponse(id=item.id, path=item.path, label=item.label) for item in result.entries],
            entry=result.entry.id if result.entry else "",
            steps=[
                FlowStepResponse(
                    index=step.index, depth=step.depth, path=step.path, name=step.name, kind=step.kind,
                    start=step.start, end=step.end, caller=step.caller, caller_path=step.caller_path,
                    call_line=step.call_line, doc=step.doc, repeated=step.repeated,
                    url=link(step.path, step.start, step.end),
                    call_url=link(step.caller_path, step.call_line, step.call_line) if step.caller_path else "",
                )
                for step in result.steps
            ],
            truncated=result.truncated,
            lines_url=str(request.url_for("get_source_lines").include_query_params(
                repository=snapshot.repository, sha=snapshot.sha,
            )),
        )

    @app.get("/map/route", response_model=RouteResponse)
    def get_route(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
    ) -> RouteResponse:
        response.headers["Cache-Control"] = "no-store"
        return route_response(request, snapshot, database, fresh=False)

    @app.post("/map/route", response_model=RouteResponse)
    def rebuild_route(request: Request, response: Response, snapshot: SnapshotIdentity) -> RouteResponse:
        response.headers["Cache-Control"] = "no-store"
        return route_response(request, snapshot, database, fresh=True)

    @app.get("/map/source-lines", response_model=SourceLinesResponse)
    def get_source_lines(
        response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        path: Annotated[str, Query(min_length=1, max_length=300)],
        start: Annotated[int, Query(ge=1)], end: Annotated[int, Query(ge=1)],
    ) -> SourceLinesResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
        file = next((item for item in files if item.path == path), None)
        if file is None:
            raise HTTPException(404, "Файл не найден в этом снимке.")
        lines, _ = dependencies.clipped_lines(file)
        last = min(max(start, end), len(lines), start + dependencies.MAX_STEP_CODE_LINES - 1)
        return SourceLinesResponse(
            path=path, start=start, end=last, lines=lines[start - 1:last],
            truncated=last < min(max(start, end), len(lines)),
        )

    @app.get("/map/edge-code", response_model=EdgeCodeResponse)
    def get_edge_code(
        response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        source: Annotated[str, Query(min_length=1, max_length=300)],
        target: Annotated[str, Query(min_length=1, max_length=300)],
    ) -> EdgeCodeResponse:
        response.headers["Cache-Control"] = "no-store"
        with snapshot_errors():
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
        by_path = {file.path: file for file in files}
        edge = next((item for item in dependencies.import_edges(files) if (item.source, item.target) == (source, target)), None)
        if edge is None:
            raise HTTPException(404, "Такой связи между файлами нет.")
        code = dependencies.edge_code(by_path[source], by_path[target], edge.names)
        return EdgeCodeResponse(
            edge=edge, source_lines=code.source_lines, target_lines=code.target_lines,
            definitions=code.definitions, truncated=code.truncated,
        )

    @app.get("/llm")
    def get_llm_status(response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        return qa.provider_status()

    @app.get("/llm/usage")
    def get_llm_usage(response: Response) -> list[dict]:
        """Сколько токенов ушло на каждый вид запросов за всё время."""
        response.headers["Cache-Control"] = "no-store"
        return storage.model_usage(database)

    @app.put("/llm")
    def set_llm_provider(choice: ProviderChoice, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        if choice.local_model is not None:
            if choice.local_model not in qa.local_status()[2]:
                raise HTTPException(422, "Такая модель в Ollama не установлена.")
            remember({"CODEMAP_OLLAMA_MODEL": choice.local_model})
        saved = {}
        if choice.provider is not None:
            qa.choose_provider(choice.provider)
            saved["llm_provider"] = choice.provider
        if choice.thorough is not None:
            qa.choose_thorough(qa.provider(), choice.thorough)
            saved[f"llm_thorough_{qa.provider()}"] = "1" if choice.thorough else "0"
        save_choices(saved)
        return qa.provider_status()

    def save_choices(choices: dict[str, str]) -> None:
        try:
            for name, value in choices.items():
                storage.save_app_setting(database, name, value)
        except sqlite3.Error:
            pass  # the choice still applies until the program is restarted

    def remember(values: dict[str, str]) -> bool:
        """Применяет настройки сразу и пишет их в settings.env. False: они действуют только до перезапуска."""
        os.environ.update(values)
        if not os.getenv("CODEMAP_PORTABLE"):  # only the launcher reads settings.env back
            return False
        try:
            launcher.save_settings(launcher.app_dir() / launcher.SETTINGS_NAME, values)
        except OSError:
            return False
        return True

    def service_access(payload: ServiceRequest) -> tuple[str, str]:
        """Адрес и ключ из формы. Сохранённый ключ подходит только к тому адресу, для которого его вводили."""
        base_url = payload.base_url.strip().rstrip("/").removesuffix("/chat/completions")
        try:
            address = urlsplit(base_url)
            schemes = {"https", "http"} if address.hostname in {"localhost", "127.0.0.1", "::1"} else {"https"}
            valid = address.hostname and address.scheme in schemes and not (
                address.username or address.query or address.fragment)
        except ValueError:
            valid = False
        # Spaces and line breaks are refused: they would add foreign lines to settings.env.
        if not valid or not re.fullmatch(r"[!-~]+", base_url):
            raise HTTPException(422, "Адрес API должен начинаться с https:// (http:// только для этого компьютера).")
        key = payload.key.strip().strip("\"'")
        if not key and base_url == qa.cloud_url():
            key = qa.llm_api_key()
        if not re.fullmatch(r"[!-~]+", key):
            raise HTTPException(422, "Вставьте ключ API этого сервиса целиком, без пробелов.")
        return base_url, key

    @app.post("/llm/models")
    def list_service_models(payload: ServiceRequest, response: Response) -> list[str]:
        response.headers["Cache-Control"] = "no-store"
        try:
            return qa.service_models(*service_access(payload))
        except qa.ModelUnavailable as error:
            raise HTTPException(422, error.reason) from error

    @app.post("/llm/service")
    def connect_llm_service(payload: ServiceRequest, response: Response) -> dict:
        """Проверяет сервис коротким запросом, сохраняет его и включает облачную модель. Ключ в ответ не попадает."""
        response.headers["Cache-Control"] = "no-store"
        base_url, key = service_access(payload)
        model = payload.model.strip()
        if not re.fullmatch(r"[!-~]+", model):
            raise HTTPException(422, "Укажите имя модели без пробелов.")
        try:
            qa.check_service(base_url, key, model)
        except qa.ModelUnavailable as error:
            raise HTTPException(422, error.reason) from error
        saved = remember({launcher.KEY_NAME: key, "CODEMAP_LLM_BASE_URL": base_url, "CODEMAP_LLM_MODEL": model})
        qa.choose_provider("cloud")
        save_choices({"llm_provider": "cloud"})
        note = "Модель ответила, подключение сохранено." if saved else "Модель ответила. Подключение действует до перезапуска."
        return {**qa.provider_status(), "note": note}

    @app.post("/llm/options")
    def set_llm_options(choice: OptionsRequest, response: Response) -> dict:
        """Модель и effort подписки. Какая модель отвечает, от этого не меняется."""
        response.headers["Cache-Control"] = "no-store"
        model = next((item for item in subscription.models(choice.provider) if item["id"] == choice.model), None)
        if model is None or choice.effort not in model["efforts"]:
            raise HTTPException(422, "Такой модели или уровня effort нет в списке.")
        subscription.choose(choice.provider, choice.model, choice.effort)
        save_choices({f"llm_options_{choice.provider}": f"{choice.model} {choice.effort}"})
        return qa.provider_status()

    @app.post("/llm/login")
    def start_llm_login(choice: LoginRequest, response: Response) -> dict:
        response.headers["Cache-Control"] = "no-store"
        try:
            subscription.login(choice.provider)
        except subscription.SubscriptionError as error:
            raise HTTPException(503, str(error)) from error
        return qa.provider_status()

    @app.get("/map/file-insight", response_model=FileInsightResponse)
    @app.post("/map/file-insight", response_model=FileInsightResponse)
    def get_file_insight(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        path: Annotated[str, Query(min_length=1, max_length=300)],
    ) -> FileInsightResponse:
        def ask() -> qa.ModelInsight:
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
            file = next((item for item in files if item.path == path), None)
            if file is None:
                raise HTTPException(404, "Файл не найден в этом снимке.")
            symbols = [symbol.name for symbol in dependencies.top_level_symbols(file)]
            edges = dependencies.import_edges(files)
            imports = [{"file": edge.target, "names": edge.names} for edge in edges if edge.source == path]
            imported_by = [{"file": edge.source, "names": edge.names} for edge in edges if edge.target == path]
            insight = qa.explain_file(path, file.text, symbols, imports[:20], imported_by[:20])
            known = set(symbols)
            return insight.model_copy(update={"parts": [part for part in insight.parts if part.name in known]})

        return insight_answer(
            database, snapshot, request, response, FileInsightResponse, qa.ModelInsight, lambda: (path, ask),
        )

    @app.get("/map/block-insight", response_model=BlockInsightResponse)
    @app.post("/map/block-insight", response_model=BlockInsightResponse)
    def get_block_insight(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        name: Annotated[str, Query(min_length=1, max_length=200)],
    ) -> BlockInsightResponse:
        """Подробное описание одного блока карты. Блоки берутся из сохранённого обзора графа."""
        def prepare():
            groups = saved_blocks(database, snapshot)
            group = next((item for item in groups.groups if item.name == name), None) if groups else None
            if group is None:
                raise HTTPException(404, "Такого блока в этом снимке нет.")

            def ask() -> qa.ModelBlockInsight:
                files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
                return graph_overview.describe_block(groups, group, files, dependencies.import_edges(files))

            # Block descriptions are kept next to file descriptions; no file of a snapshot has such a path.
            return block_key("block", name, groups.groups), ask

        return insight_answer(database, snapshot, request, response, BlockInsightResponse, qa.ModelBlockInsight, prepare)

    @app.get("/map/edge-insight", response_model=LinkInsightResponse)
    @app.post("/map/edge-insight", response_model=LinkInsightResponse)
    def get_edge_insight(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        source: Annotated[str, Query(min_length=1, max_length=300)],
        target: Annotated[str, Query(min_length=1, max_length=300)],
    ) -> LinkInsightResponse:
        """Зачем один файл берёт код у другого: объяснение стрелки между файлами."""
        def ask() -> qa.ModelLinkInsight:
            files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
            by_path = {file.path: file for file in files}
            edges = dependencies.import_edges(files)
            edge = next((item for item in edges if (item.source, item.target) == (source, target)), None)
            if edge is None:
                raise HTTPException(404, "Такой связи между файлами нет.")
            groups = saved_blocks(database, snapshot)
            return graph_overview.describe_edge(groups, edge, by_path[source], by_path[target])

        return insight_answer(
            database, snapshot, request, response, LinkInsightResponse, qa.ModelLinkInsight,
            lambda: (f"edge:{source}>{target}", ask),
        )

    @app.get("/map/link-insight", response_model=LinkInsightResponse)
    @app.post("/map/link-insight", response_model=LinkInsightResponse)
    def get_link_insight(
        request: Request, response: Response, snapshot: Annotated[SnapshotIdentity, Query()],
        source: Annotated[str, Query(min_length=1, max_length=200)],
        target: Annotated[str, Query(min_length=1, max_length=200)],
    ) -> LinkInsightResponse:
        """Зачем один блок карты берёт код у другого: объяснение объединённой стрелки."""
        def prepare():
            groups = saved_blocks(database, snapshot)
            blocks = {item.name: item for item in groups.groups} if groups else {}
            missing = HTTPException(404, "Такой связи между блоками нет.")
            if source not in blocks or target not in blocks:
                raise missing

            def ask() -> qa.ModelLinkInsight:
                files = storage.snapshot_python_files(database, snapshot.repository, snapshot.sha)
                insight = graph_overview.describe_link(
                    groups, blocks[source], blocks[target], dependencies.import_edges(files),
                    {file.path: file for file in files},
                )
                if insight is None:
                    raise missing
                return insight

            return block_key("link", f"{source}>{target}", [blocks[source], blocks[target]]), ask

        return insight_answer(database, snapshot, request, response, LinkInsightResponse, qa.ModelLinkInsight, prepare)

    @app.post("/import", response_class=HTMLResponse)
    def import_snapshot(request: Request, url: Annotated[str, Form()] = ""):
        try:
            remote = repository.Repository(name=url)
        except ValidationError as error:
            return render(request, url=url, message=error.errors()[0]["msg"], status=422)

        try:
            sha, files = import_jobs.load_snapshot(remote)
            storage.save_snapshot(database, remote.name, sha, files)
        except repository.ImportFailure as error:
            return render(request, url=url, message=str(error), status=error.status_code)
        except sqlite3.Error:
            return render(request, url=url, message="Не удалось сохранить снимок в SQLite. Повторите импорт.", status=503)
        return RedirectResponse(request.url_for("index"), status_code=303)

    @app.post("/import/jobs", status_code=202)
    def start_background_import(request: Request, response: Response, payload: ImportRequest) -> import_jobs.ImportJob:
        try:
            remote = repository.Repository(name=payload.url)
            job = request.app.state.import_jobs.start(remote)
        except ValidationError as error:
            raise HTTPException(422, error.errors()[0]["msg"]) from error
        except repository.ImportFailure as error:
            raise HTTPException(error.status_code, str(error)) from error
        response.headers["Location"] = str(request.url_for("background_import_status", job_id=job.id))
        response.headers["Cache-Control"] = "no-store"
        return job

    @app.get("/import/jobs/{job_id}")
    def background_import_status(request: Request, response: Response, job_id: str) -> import_jobs.ImportJob:
        job = request.app.state.import_jobs.get(job_id)
        if job is None:
            raise HTTPException(404, "Задача импорта недоступна. Повторите импорт.")
        response.headers["Cache-Control"] = "no-store"
        return job

    @app.post("/snapshots/open")
    def open_snapshot(request: Request, snapshot: Annotated[SnapshotIdentity, Form()]):
        with snapshot_errors():
            storage.activate_snapshot(database, snapshot.repository, snapshot.sha)
        return RedirectResponse(request.url_for("index"), status_code=303)

    @app.post("/workspace/open")
    def open_snapshot_json(request: Request, response: Response, snapshot: SnapshotIdentity) -> dict:
        with snapshot_errors():
            storage.activate_snapshot(database, snapshot.repository, snapshot.sha)
        response.headers["Cache-Control"] = "no-store"
        return workspace_context(request)["workspace_data"]

    @app.delete("/snapshots", status_code=204)
    def delete_saved_snapshot(snapshot: Annotated[SnapshotIdentity, Query()]) -> Response:
        with snapshot_errors():
            storage.delete_archived_snapshot(database, snapshot.repository, snapshot.sha)
        return Response(status_code=204)

    return app


app = create_app()
