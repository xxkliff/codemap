import ast
import re
from collections import deque
from dataclasses import dataclass
from pathlib import PurePosixPath

from codemap.dependencies import ImportEdge, pagerank
from codemap.repository import SourceFile
from codemap.storage import physical_lines


_ENTRY_LIMIT = 8
_CENTRAL_LIMIT = 8
_READING_LIMIT = 12
_ENTRY_FILENAMES = {"app.py", "asgi.py", "cli.py", "main.py", "manage.py", "run.py", "server.py", "wsgi.py"}
_ENTRY_FUNCTIONS = {"application", "cli", "create_app", "main", "run"}
_FRAMEWORK_ENTRIES = {
    "aiohttp.web.Application", "argparse.ArgumentParser", "click.command", "click.group",
    "django.core.asgi.get_asgi_application", "django.core.wsgi.get_wsgi_application",
    "fastapi.FastAPI", "flask.Flask", "starlette.applications.Starlette", "typer.Typer", "typer.run",
    "uvicorn.run",
}
_DEFINITIONS = (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)


@dataclass(frozen=True)
class GuideItem:
    path: str
    start_line: int
    end_line: int
    description: str | None


@dataclass(frozen=True)
class Guide:
    entry_points: list[GuideItem]
    central_modules: list[GuideItem]
    reading_order: list[GuideItem]


@dataclass(frozen=True)
class _Module:
    overview: GuideItem
    is_test: bool
    entry: tuple[int, GuideItem] | None = None


def _is_test(path: PurePosixPath) -> bool:
    name = path.name.lower()
    return (
        any(part.lower() in {"test", "tests", "testing"} for part in path.parts[:-1])
        or name in {"conftest.py", "test.py", "tests.py"}
        or name.startswith("test_")
        or name.endswith("_test.py")
    )


def _is_main_guard(statement: ast.stmt) -> bool:
    if not isinstance(statement, ast.If) or not isinstance(statement.test, ast.Compare):
        return False
    condition = statement.test
    if len(condition.ops) != 1 or not isinstance(condition.ops[0], ast.Eq):
        return False
    name, value = condition.left, condition.comparators[0]
    if isinstance(name, ast.Constant):
        name, value = value, name
    return (
        isinstance(name, ast.Name) and name.id == "__name__"
        and isinstance(value, ast.Constant) and value.value == "__main__"
    )


def _import_aliases(body: list[ast.stmt]) -> dict[str, str]:
    aliases = {}
    for statement in body:
        if isinstance(statement, ast.Import):
            for alias in statement.names:
                root = alias.name.partition(".")[0]
                aliases[alias.asname or root] = alias.name if alias.asname else root
        elif isinstance(statement, ast.ImportFrom) and statement.level == 0 and statement.module:
            for alias in statement.names:
                aliases[alias.asname or alias.name] = f"{statement.module}.{alias.name}"
    return aliases


def _qualified_name(expression: ast.AST, aliases: dict[str, str]) -> str:
    attributes = []
    while isinstance(expression, ast.Attribute):
        attributes.append(expression.attr)
        expression = expression.value
    if isinstance(expression, ast.Name) and expression.id in aliases:
        return ".".join((aliases[expression.id], *reversed(attributes)))
    return ""


def _framework_entry(body: list[ast.stmt]) -> ast.stmt | None:
    aliases = _import_aliases(body)
    for statement in body:
        if isinstance(statement, _DEFINITIONS):
            expressions = statement.decorator_list
        elif isinstance(statement, (ast.AnnAssign, ast.Assign, ast.Expr)) and isinstance(statement.value, ast.Call):
            expressions = [statement.value]
        else:
            continue
        if any(
            _qualified_name(expression.func if isinstance(expression, ast.Call) else expression, aliases)
            in _FRAMEWORK_ENTRIES for expression in expressions
        ):
            return statement
    return None


_RST_ROLE = re.compile(r":[a-z]+:`~?\.?([^`]+)`")
_SENTENCE_END = re.compile(r"(?<!\be\.g)(?<!\bi\.e)(?<=[.!?])\s+(?=[A-ZА-ЯЁ`\"'(\[])")


def _clean_summary(docstring: str) -> str | None:
    lines = docstring.strip().splitlines()
    paragraph: list[str] = []
    for raw in lines:
        stripped = raw.strip()
        if not stripped:
            break
        paragraph.append(stripped)
    if not paragraph:
        return None
    joined = _RST_ROLE.sub(r"`\1`", " ".join(paragraph))
    # Prefer the first complete sentence so wrapped PEP-8 docstrings are not cut mid-phrase.
    first_sentence = _SENTENCE_END.split(joined, maxsplit=1)[0].strip()
    summary = first_sentence or joined
    if len(summary) <= 180:
        return summary
    clipped = summary[:179].rsplit(" ", 1)[0].rstrip(",;:")
    return (clipped or summary[:179].rstrip()) + "…"


def _description(node: ast.AST) -> str | None:
    if not isinstance(node, (ast.Module, *_DEFINITIONS)):
        return None
    docstring = ast.get_docstring(node)
    if not docstring or not docstring.strip():
        return None
    return _clean_summary(docstring)


def _source_item(path: str, lines: list[str], node: ast.stmt, description: str | None) -> GuideItem:
    start = node.lineno
    if isinstance(node, _DEFINITIONS) and node.decorator_list:
        start = node.decorator_list[0].lineno
        # AST positions for parenthesized decorators can start below the @ token.
        while start > 1 and not lines[start - 1].lstrip().startswith("@"):
            start -= 1
    return GuideItem(path, start, node.end_lineno or node.lineno, description)


def _inspect_module(file: SourceFile) -> _Module | None:
    path = PurePosixPath(file.path)
    if path.suffix.lower() != ".py":
        return None
    lines = physical_lines(file.text)
    if not lines:
        return None
    overview = GuideItem(file.path, 1, min(len(lines), 24), None)
    try:
        tree = ast.parse(file.text)
    except (SyntaxError, RecursionError):
        return _Module(overview, _is_test(path))

    description = _description(tree)
    if description:
        overview = _source_item(file.path, lines, tree.body[0], description)
    elif tree.body:
        definition = next((node for node in tree.body if isinstance(node, _DEFINITIONS)), tree.body[0])
        overview = _source_item(file.path, lines, definition, _description(definition))

    guard = next((node for node in tree.body if _is_main_guard(node)), None)
    entry = None
    if path.name == "__main__.py":
        launch = guard or next((
            node for node in tree.body if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
        ), None)
        entry = (0, _source_item(file.path, lines, launch, description) if launch else overview)
    elif guard:
        entry = (1, _source_item(file.path, lines, guard, description))
    elif framework := _framework_entry(tree.body):
        entry = (2, _source_item(file.path, lines, framework, _description(framework) or description))
    elif path.name in _ENTRY_FILENAMES:
        function = next((
            node for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in _ENTRY_FUNCTIONS
        ), None)
        if function:
            entry = (3, _source_item(file.path, lines, function, _description(function) or description))
    return _Module(overview, _is_test(path), entry)


def build_guide(files: list[SourceFile], edges: list[ImportEdge]) -> Guide:
    """Build a guide from static entry-point hints and the directed import graph.

    Tests are visited after application files and their imports do not affect
    application centrality. PageRank orders modules by their place in the import graph.
    Reading follows importer-to-imported
    edges breadth-first, starting at entry points or disconnected importers.
    """
    modules = {file.path: module for file in files if (module := _inspect_module(file)) is not None}
    outgoing: dict[str, set[str]] = {path: set() for path in modules}
    incoming = dict.fromkeys(modules, 0)
    for edge in edges:
        if (
            edge.source in modules
            and edge.target in modules
            and edge.source != edge.target
            and modules[edge.source].is_test == modules[edge.target].is_test
            and edge.target not in outgoing[edge.source]
        ):
            outgoing[edge.source].add(edge.target)
            incoming[edge.target] += 1

    entries = sorted(
        (module.is_test, module.entry[0], path, module.entry[1])
        for path, module in modules.items() if module.entry is not None
    )
    weights = pagerank(outgoing)
    ranked = sorted(modules, key=lambda path: (modules[path].is_test, -round(weights[path], 10), -incoming[path], path))
    rank = {path: position for position, path in enumerate(ranked)}
    central = [modules[path].overview for path in ranked if incoming[path]]

    reading = []
    seen = set()
    entry_items = {path: item for _, _, path, item in entries}
    for is_test in (False, True):
        paths = [path for path in ranked if modules[path].is_test == is_test]
        starts = [path for test, _, path, _ in entries if test == is_test]
        roots = [path for path in paths if not incoming[path] and outgoing[path]]
        for start in (*starts, *roots, *paths):
            queue = deque([start])
            while queue and len(reading) < _READING_LIMIT:
                path = queue.popleft()
                if path in seen:
                    continue
                seen.add(path)
                reading.append(entry_items.get(path, modules[path].overview))
                queue.extend(sorted(outgoing[path], key=rank.__getitem__))

    return Guide([item for _, _, _, item in entries[:_ENTRY_LIMIT]], central[:_CENTRAL_LIMIT], reading)
