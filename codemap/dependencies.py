import ast
from collections import defaultdict
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import PurePosixPath

from codemap.chunking import physical_lines
from codemap.repository import SourceFile


type ModuleName = tuple[str, ...]
type ModuleIndex = dict[ModuleName, str]


@dataclass(frozen=True)
class Use:
    owner: str
    name: str
    line: int


@dataclass(frozen=True)
class ImportEdge:
    source: str
    target: str
    lines: list[int]
    # Details for the graph panel; they do not take part in equality.
    names: list[str] = field(default_factory=list, compare=False)
    uses: list[Use] = field(default_factory=list, compare=False)


@dataclass(frozen=True)
class Symbol:
    name: str
    kind: str
    line: int
    doc: str = ""


@dataclass(frozen=True)
class Definition:
    name: str
    kind: str
    start: int
    end: int


@dataclass(frozen=True)
class EdgeCode:
    source_lines: list[str]
    target_lines: list[str]
    definitions: list[Definition]
    truncated: bool


MODULE_OWNER = "<модуль>"
MAX_CODE_LINES = 800
MAX_STEP_CODE_LINES = 200
MAX_LINE_LENGTH = 400
MAX_USES_PER_EDGE = 30
MAX_SYMBOLS_PER_FILE = 60
# How many snapshots keep their parsed imports in memory.
ANALYZED_SNAPSHOTS = 4


def top_level_symbols(file: SourceFile) -> list[Symbol]:
    return list(parsed_symbols(file))


@lru_cache(maxsize=2000)
def parsed_symbols(file: SourceFile) -> tuple[Symbol, ...]:
    try:
        tree = ast.parse(file.text)
    except (SyntaxError, RecursionError):
        return ()
    symbols = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            kind = "class" if isinstance(node, ast.ClassDef) else "function"
            doc = (ast.get_docstring(node) or "").strip().split("\n")[0][:120]
            symbols.append(Symbol(node.name, kind, node.lineno, doc))
    return tuple(symbols[:MAX_SYMBOLS_PER_FILE])


def _outline_entry(node: ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef, after: int) -> str:
    """Определение одной строкой. У класса, начало которого видно, перечислены только методы ниже строки after."""
    doc = (ast.get_docstring(node) or "").strip().split("\n")[0][:120]
    if isinstance(node, ast.ClassDef):
        head = f"class {node.name}"
        inside = [item.name for item in node.body
                  if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)) and item.lineno > after]
        label = "методы"
    else:
        # Names only: annotations and defaults may take more room than the code itself.
        args = node.args
        names = [item.arg for item in (*args.posonlyargs, *args.args)]
        names += [f"*{args.vararg.arg}"] if args.vararg else []
        names += [item.arg for item in args.kwonlyargs]
        names += [f"**{args.kwarg.arg}"] if args.kwarg else []
        head = f"def {node.name}({', '.join(names)})"
        calls = sorted((item for item in ast.walk(node) if isinstance(item, ast.Call)), key=lambda item: item.lineno)
        inside = [getattr(item.func, "attr", getattr(item.func, "id", "")) for item in calls]
        label = "вызывает"
    inside = list(dict.fromkeys(filter(None, inside)))[:12]
    return f"{node.lineno}: {head}{f' — {doc}' if doc else ''}{f'; {label}: ' + ', '.join(inside) if inside else ''}"


def fit_source(source: str, limit: int) -> tuple[str, str]:
    """Код файла и опись того, что не поместилось; вместе не длиннее limit. Опись пуста, если поместилось всё."""
    if len(source) <= limit:
        return source, ""
    try:
        tree = ast.parse(source)
    except (SyntaxError, RecursionError, ValueError):
        return source[:limit], ""

    def start(size: int) -> str:
        return source[:size].rpartition("\n")[0] or source[:size]

    def outline(code: str) -> str:
        last = code.count("\n") + 1
        hidden = [
            node for node in tree.body
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
            and (node.lineno > last or isinstance(node, ast.ClassDef) and (node.end_lineno or 0) > last)
        ][:MAX_SYMBOLS_PER_FILE]
        # Many definitions share the room equally, so that none of them disappears.
        share = limit // 3 // max(len(hidden), 1) - 1
        return "\n".join(_outline_entry(node, last)[:share] for node in hidden)

    # A short outline leaves room for more code, and then there is less to outline.
    code = start(limit - len(outline(start(limit - limit // 3))) - 1)
    rest = outline(code)
    return code, rest[:limit - len(code)]


def clipped_lines(file: SourceFile) -> tuple[list[str], bool]:
    lines = [line[:MAX_LINE_LENGTH] for line in physical_lines(file.text)]
    return lines[:MAX_CODE_LINES], len(lines) > MAX_CODE_LINES


def edge_code(source: SourceFile, target: SourceFile, names: list[str]) -> EdgeCode:
    """Code of both files joined by an import, with the definitions of the imported names."""
    try:
        tree = ast.parse(target.text)
    except (SyntaxError, RecursionError):
        tree = ast.Module(body=[], type_ignores=[])
    wanted = set(names)
    definitions = []
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name in wanted:
            kind = "class" if isinstance(node, ast.ClassDef) else "function"
            first = min([node.lineno, *(item.lineno for item in node.decorator_list)])
            definitions.append(Definition(node.name, kind, first, node.end_lineno or node.lineno))
    source_lines, source_cut = clipped_lines(source)
    target_lines, target_cut = clipped_lines(target)
    return EdgeCode(source_lines, target_lines, definitions, source_cut or target_cut)


def collect_uses(tree: ast.Module, bindings: dict[str, tuple[str, str | None]]) -> dict[str, list[Use]]:
    """Find where imported names are used, grouped by the file they come from.

    bindings maps a local name to (target path, original name); original is None
    for `import module`, where the used member is the attribute after the name.
    """
    found: dict[str, set[Use]] = defaultdict(set)
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            continue
        owner = node.name if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) else MODULE_OWNER
        for item in ast.walk(node):
            if isinstance(item, ast.Name) and isinstance(item.ctx, ast.Load) and item.id in bindings:
                target, original = bindings[item.id]
                if original is not None:
                    found[target].add(Use(owner, original, item.lineno))
            elif isinstance(item, ast.Attribute) and isinstance(item.value, ast.Name) and item.value.id in bindings:
                target, original = bindings[item.value.id]
                if original is None:
                    found[target].add(Use(owner, item.attr, item.lineno))
    return {
        target: sorted(uses, key=lambda use: (use.line, use.owner, use.name))[:MAX_USES_PER_EDGE]
        for target, uses in found.items()
    }


def pagerank(outgoing: dict[str, set[str]]) -> dict[str, float]:
    if not outgoing:
        return {}
    paths = sorted(outgoing)
    count = len(paths)
    damping = 0.85
    targets = {path: sorted(outgoing[path]) for path in paths}
    sinks = [path for path in paths if not targets[path]]
    rank = dict.fromkeys(paths, 1 / count)
    for _ in range(50):
        base = (1 - damping + damping * sum(rank[path] for path in sinks)) / count
        updated = dict.fromkeys(paths, base)
        for path in paths:
            if targets[path]:
                share = damping * rank[path] / len(targets[path])
                for target in targets[path]:
                    updated[target] += share
        change = sum(abs(updated[path] - rank[path]) for path in paths)
        rank = updated
        if change < 1e-8:
            break
    return rank


def module_index(paths: list[str], prefix: str = "") -> ModuleIndex:
    modules: ModuleIndex = {}
    for path in paths:
        if not path.startswith(prefix):
            continue
        relative = PurePosixPath(path.removeprefix(prefix))
        if relative.suffix != ".py":
            continue
        package = relative.name == "__init__.py"
        name = relative.parts[:-1] if package else relative.with_suffix("").parts
        if name and all(part.isidentifier() for part in name):
            if package or name not in modules:
                modules[name] = path

    # A module file with the same name as a namespace directory hides that directory.
    return {
        name: path
        for name, path in modules.items()
        if all(prefix not in modules or modules[prefix].endswith("/__init__.py")
               for prefix in (name[:length] for length in range(1, len(name))))
    }


def from_target(modules: ModuleIndex, base: ModuleName, name: str) -> str | None:
    parent = modules.get(base)
    if name != "*" and (parent is None or parent.endswith("/__init__.py")):
        return modules.get((*base, name), parent)
    return parent


def import_edges(
    files: list[SourceFile], bindings_out: dict[str, dict[str, tuple[str, str | None]]] | None = None,
) -> list[ImportEdge]:
    """Imports between the files; bindings_out also receives what every file calls the things it imports.

    Parsing a large project takes a second, and the graph, the arrows and every question ask for the same
    files, so the answer is remembered by their contents: a changed file is parsed again.
    """
    edges, bindings = analyzed_imports(tuple(files))
    if bindings_out is not None:
        bindings_out.update((path, dict(found)) for path, found in bindings.items())
    return list(edges)


@lru_cache(maxsize=ANALYZED_SNAPSHOTS)
def analyzed_imports(
    files: tuple[SourceFile, ...],
) -> tuple[tuple[ImportEdge, ...], dict[str, dict[str, tuple[str, str | None]]]]:
    bindings_out: dict[str, dict[str, tuple[str, str | None]]] = {}
    paths = [file.path for file in files]
    root_modules = module_index(paths)
    src_modules = {} if "src/__init__.py" in paths else module_index(paths, "src/")
    absolute_indexes = (root_modules, src_modules)
    edges: dict[tuple[str, str], set[int]] = defaultdict(set)
    imported: dict[tuple[str, str], set[str]] = defaultdict(set)
    uses: dict[tuple[str, str], list[Use]] = {}

    for file in files:
        try:
            tree = ast.parse(file.text)
        except (SyntaxError, RecursionError):
            continue
        in_src = bool(src_modules) and file.path.startswith("src/")
        relative_path = file.path.removeprefix("src/") if in_src else file.path
        package = PurePosixPath(relative_path).parts[:-1]
        bindings: dict[str, tuple[str, str | None]] = {}
        for statement in ast.walk(tree):
            if isinstance(statement, ast.Import):
                matches = (
                    {index.get(tuple(alias.name.split("."))) for index in absolute_indexes}
                    for alias in statement.names
                )
            elif isinstance(statement, ast.ImportFrom):
                base = tuple(statement.module.split(".")) if statement.module else ()
                indexes = absolute_indexes
                if statement.level:
                    if statement.level > len(package) or not all(part.isidentifier() for part in package):
                        continue
                    base = (*package[:len(package) - statement.level + 1], *base)
                    indexes = (src_modules if in_src else root_modules,)
                matches = (
                    {from_target(index, base, alias.name) for index in indexes}
                    for alias in statement.names
                )
            else:
                continue

            for alias, candidates in zip(statement.names, matches):
                candidates.discard(None)
                if len(candidates) == 1:
                    target = candidates.pop()
                    if target != file.path:
                        edges[file.path, target].add(statement.lineno)
                        imported[file.path, target].add(alias.name)
                        if isinstance(statement, ast.Import):
                            if alias.asname or "." not in alias.name:
                                bindings[alias.asname or alias.name] = (target, None)
                        elif alias.name != "*":
                            submodule = PurePosixPath(target).stem == alias.name
                            bindings[alias.asname or alias.name] = (target, None if submodule else alias.name)
        bindings_out[file.path] = bindings
        for target, found in collect_uses(tree, bindings).items():
            uses[file.path, target] = found

    return tuple(
        ImportEdge(source, target, sorted(lines), sorted(imported[source, target]), uses.get((source, target), []))
        for (source, target), lines in sorted(edges.items())
    ), bindings_out
