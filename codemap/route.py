"""Маршрут по проекту: один понятный сценарий от начала до конца для человека, который видит код впервые.

ИИ выбирает сценарий и шаги и объясняет их. Код, номера строк и связи файлов берутся только из снимка: модель
называет файл и функцию, а сервер сам находит их и отбрасывает всё, чего в проекте нет.
"""
import ast
from collections import Counter
from pathlib import PurePosixPath

from pydantic import BaseModel

from codemap import dependencies, execution, overview, qa
from codemap.repository import SourceFile

# Больше файлов и имён в один запрос не нужно: сценарий проходит по главным.
FILE_LIMIT = 120
SYMBOL_LIMIT = 10
METHOD_LIMIT = 8
README_LIMIT = 3000
RUN_LIMIT = 40
STEP_LIMIT = 8
MINIMUM_STEPS = 3
# Столько строк одного шага видит модель, когда объясняет его.
NARRATED_LINES = 120
HIGHLIGHT_LINES = 14
ENTRY_NAMES = {"__main__.py", "__init__.py", "main.py", "cli.py", "app.py"}


class RouteStep(BaseModel):
    path: str
    symbol: str
    start: int
    end: int
    phase: str
    title: str
    text: str
    look: str
    file_role: str
    next: str
    highlight: list[tuple[int, int]]


class RouteContent(BaseModel):
    summary: str
    title: str
    question: str
    example: str
    steps: list[RouteStep]
    takeaways: list[str]
    quiz: qa.RouteQuiz


def symbol_ranges(file: SourceFile) -> dict[str, tuple[int, int]]:
    """Строки каждой функции, класса и метода файла, вместе с декораторами."""
    try:
        tree = ast.parse(file.text)
    except (SyntaxError, RecursionError, ValueError):
        return {}
    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    ranges: dict[str, tuple[int, int]] = {}

    def add(name: str, node: ast.stmt) -> None:
        first = min([node.lineno, *(item.lineno for item in node.decorator_list)])
        ranges[name] = (first, node.end_lineno or node.lineno)

    for node in tree.body:
        if isinstance(node, (*functions, ast.ClassDef)):
            add(node.name, node)
            if isinstance(node, ast.ClassDef):
                for item in node.body:
                    if not isinstance(item, functions):
                        continue
                    name = f"{node.name}.{item.name}"
                    # A setter has the name of its property; the code people look for is the one that reads it.
                    writes = any(isinstance(mark, ast.Attribute) and mark.attr in {"setter", "deleter"}
                                 for mark in item.decorator_list)
                    if not (writes and name in ranges):
                        add(name, item)
    return ranges


def outline(ranges: dict[str, tuple[int, int]]) -> list[str]:
    """Короткая опись файла для модели: имя и число строк, у классов — главные методы."""
    def size(name: str) -> int:
        start, end = ranges[name]
        return end - start + 1

    described = []
    for name in [name for name in ranges if "." not in name][:SYMBOL_LIMIT]:
        methods = [item for item in ranges if item.startswith(f"{name}.")]
        # Creation and the public behaviour of a class say more than its service methods.
        methods.sort(key=lambda item: (item.rsplit(".")[-1] not in {"__init__", "__new__", "__call__"},
                                       item.rsplit(".")[-1].startswith("_"), ranges[item]))
        inside = ", ".join(f"{item.rsplit('.')[-1]} {size(item)}" for item in methods[:METHOD_LIMIT])
        described.append(f"{name} {size(name)}: {inside}" if inside else f"{name} {size(name)}")
    return described


def _chosen_files(files: list[SourceFile], edges: list[dependencies.ImportEdge], run: list[str]) -> list[SourceFile]:
    code = [file for file in files if not overview.is_test(file.path)] or files
    used = Counter(edge.target for edge in edges)
    ranked = sorted(code, key=lambda file: (
        file.path not in run, PurePosixPath(file.path).name not in ENTRY_NAMES, -used[file.path], file.path,
    ))
    return sorted(ranked[:FILE_LIMIT], key=lambda file: file.path)


def _resolve(plan: qa.ModelRoutePlan, chosen: list[SourceFile]) -> list[tuple[qa.RoutePlanStep, SourceFile, str, int, int]]:
    """Шаги плана, которые действительно есть в коде."""
    found = []
    seen: set[tuple[str, str]] = set()
    for step in plan.steps:
        if step.file >= len(chosen):
            continue
        file = chosen[step.file]
        ranges = symbol_ranges(file)
        symbol = step.symbol.strip().removesuffix("()")
        if symbol and symbol not in ranges:
            symbol = symbol.rpartition(".")[0]  # the method is not there, but its class may be
            if symbol not in ranges:
                continue
        lines, _ = dependencies.clipped_lines(file)
        if not lines or (file.path, symbol) in seen:
            continue
        seen.add((file.path, symbol))
        start, end = ranges[symbol] if symbol else (1, len(lines))
        if start > len(lines):
            continue
        end = min(end, len(lines), start + dependencies.MAX_STEP_CODE_LINES - 1)
        found.append((step, file, symbol, start, end))
    return found[:STEP_LIMIT]


def _highlight(ranges: list[qa.LineRange], start: int, end: int) -> list[tuple[int, int]]:
    result = []
    for item in ranges:
        first, last = max(item.start, start), min(item.end, end)
        if first <= last:
            result.append((first, min(last, first + HIGHLIGHT_LINES - 1)))
    return sorted(result)[:3]


def build(project: str, sha: str, readme: str, files: list[SourceFile]) -> RouteContent:
    """Два запроса к модели: сначала сценарий и шаги, затем объяснение по настоящему коду этих шагов."""
    bindings: dict[str, dict[str, tuple[str, str | None]]] = {}
    edges = dependencies.import_edges(files, bindings)
    flow = execution.execution(files, bindings)
    run = [
        {"path": step.path, "name": step.name, "depth": step.depth}
        for step in flow.steps if not step.repeated
    ][:RUN_LIMIT]
    chosen = _chosen_files(files, edges, [step["path"] for step in run])
    number = {file.path: index for index, file in enumerate(chosen)}
    described = [
        {"i": index, "path": file.path, "doc": overview.module_doc(file), "symbols": outline(symbol_ranges(file))}
        for index, file in enumerate(chosen)
    ]
    run_records = [
        {"file": number[step["path"]], "name": step["name"], "depth": step["depth"]}
        for step in run if step["path"] in number
    ]
    plan = qa.plan_route(project, readme[:README_LIMIT], described, run_records)

    resolved = _resolve(plan, chosen)
    if len(resolved) < MINIMUM_STEPS:
        raise qa.InvalidModelResponse
    records = []
    for index, (step, file, symbol, start, end) in enumerate(resolved, 1):
        lines, _ = dependencies.clipped_lines(file)
        shown = lines[start - 1:min(end, start + NARRATED_LINES - 1)]
        records.append({
            "n": index, "path": file.path, "symbol": symbol, "title": step.title,
            "code": "\n".join(f"{line_number}: {line}" for line_number, line in enumerate(shown, start)),
        })
    scenario = {"project": project, "title": plan.title, "question": plan.question, "example": plan.example}
    told = qa.narrate_route(scenario, records)
    texts = {item.n: item for item in told.steps}

    explained = [index for index in range(1, len(resolved) + 1) if index in texts]
    # Looking at the code itself, the model takes back a step it added for a similar name. A route is never left too short.
    running = [index for index in explained if texts[index].runs]
    kept = running if len(running) >= MINIMUM_STEPS else explained
    if len(kept) < MINIMUM_STEPS:
        raise qa.InvalidModelResponse
    steps = []
    for index in kept:
        step, file, symbol, start, end = resolved[index - 1]
        told_step = texts[index]
        steps.append(RouteStep(
            path=file.path, symbol=symbol, start=start, end=end, phase=step.phase, title=step.title,
            text=told_step.text, look=told_step.look, file_role=told_step.file_role,
            # The words about what comes next are about the step the model saw there; it may be gone.
            next=told_step.next if index + 1 in kept else "",
            highlight=_highlight(told_step.lines, start, end),
        ))

    # Models tend to put the right answer first; the answers are turned by a number fixed for the snapshot.
    turn = int(sha[:4], 16) % 3
    answers = told.quiz.answers[turn:] + told.quiz.answers[:turn]
    quiz = qa.RouteQuiz(question=told.quiz.question, answers=answers, correct=(told.quiz.correct - turn) % 3)
    return RouteContent(
        summary=plan.summary, title=plan.title, question=plan.question, example=plan.example.strip("\n"),
        steps=steps, takeaways=told.takeaways, quiz=quiz,
    )
