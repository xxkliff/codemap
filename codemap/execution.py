"""Order in which a program runs: which function calls which, starting from an entry point."""
import ast
from dataclasses import dataclass, field

from codemap import dependencies
from codemap.guide import _ENTRY_FILENAMES, _ENTRY_FUNCTIONS, _is_main_guard, _is_test
from pathlib import PurePosixPath
from codemap.repository import SourceFile


MAX_DEPTH = 5
MAX_STEPS = 120
MAX_ENTRIES = 8

type Definition = ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef
type Key = tuple[str, str]


@dataclass(frozen=True)
class Entry:
    id: str
    path: str
    label: str


@dataclass(frozen=True)
class FlowStep:
    index: int
    depth: int
    path: str
    name: str
    kind: str  # entry | function | class | method
    start: int
    end: int
    caller_path: str = ""
    caller: str = ""
    call_line: int = 0
    doc: str = ""
    repeated: bool = False


@dataclass(frozen=True)
class Execution:
    entries: list[Entry]
    entry: Entry | None
    steps: list[FlowStep]
    truncated: bool = False


@dataclass
class _Root:
    entry: Entry
    path: str
    name: str
    start: int
    end: int
    body: list[ast.stmt]
    owner: str = ""


@dataclass
class _Module:
    tree: ast.Module
    defs: dict[str, Definition] = field(default_factory=dict)
    methods: dict[str, dict[str, Definition]] = field(default_factory=dict)


def _doc(node: ast.AST) -> str:
    text = ast.get_docstring(node) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Module)) else None
    return text.strip().splitlines()[0][:160] if text and text.strip() else ""


def _end(node: ast.AST) -> int:
    return getattr(node, "end_lineno", None) or node.lineno


def _calls(body: list[ast.stmt]) -> list[ast.Call]:
    """Calls of one body in execution order; inner calls run before the call that takes them as arguments."""
    found: list[ast.Call] = []

    def visit(node: ast.AST) -> None:
        # Exceptions are built only when something goes wrong, so a raise is not part of the normal run.
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda, ast.Raise)):
            return
        if isinstance(node, ast.Call):
            found.append(node)
        for child in ast.iter_child_nodes(node):
            visit(child)

    for statement in body:
        visit(statement)
    return sorted(found, key=lambda call: (_end(call), getattr(call, "end_col_offset", 0) or 0))


def _aliases(body: list[ast.stmt]) -> dict[str, list[str]]:
    """`parser = parse_csv` (maybe in several branches): calls of `parser` may run any of the assigned names."""
    found: dict[str, list[str]] = {}

    def visit(node: ast.AST) -> None:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            return
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Name):
            for target in node.targets:
                if isinstance(target, ast.Name) and node.value.id not in found.setdefault(target.id, []):
                    found[target.id].append(node.value.id)
        for child in ast.iter_child_nodes(node):
            visit(child)

    for statement in body:
        visit(statement)
    return found


def _modules(files: list[SourceFile]) -> dict[str, _Module]:
    modules: dict[str, _Module] = {}
    for file in files:
        try:
            tree = ast.parse(file.text)
        except (SyntaxError, RecursionError):
            continue
        module = _Module(tree)
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                module.defs[node.name] = node
                if isinstance(node, ast.ClassDef):
                    module.methods[node.name] = {
                        item.name: item for item in node.body if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef))
                    }
        modules[file.path] = module
    return modules


def _roots(modules: dict[str, _Module]) -> list[_Root]:
    roots: list[_Root] = []
    for path in sorted(modules, key=lambda item: (PurePosixPath(item).name != "__main__.py", item)):
        if _is_test(PurePosixPath(path)):
            continue
        module = modules[path]
        name = PurePosixPath(path).name
        guard = next((node for node in module.tree.body if _is_main_guard(node)), None)
        if name == "__main__.py":
            body = [node for node in module.tree.body if not isinstance(node, (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))]
            if guard is not None:
                body = guard.body
            roots.append(_Root(Entry(f"{path}::", path, f"{path} — запуск пакета"), path, "", 1, len(module.tree.body) and _end(module.tree.body[-1]), body))
        elif guard is not None:
            roots.append(_Root(Entry(f"{path}::", path, f"{path} — запуск файла"), path, "", guard.lineno, _end(guard), guard.body))
        elif name in _ENTRY_FILENAMES:
            function = next((module.defs[item] for item in _ENTRY_FUNCTIONS if isinstance(module.defs.get(item), (ast.FunctionDef, ast.AsyncFunctionDef))), None)
            if function is not None:
                roots.append(_Root(Entry(f"{path}::{function.name}", path, f"{path} — {function.name}()"), path, function.name, function.lineno, _end(function), function.body))
    return roots[:MAX_ENTRIES]


def execution(
    files: list[SourceFile], bindings: dict[str, dict[str, tuple[str, str | None]]], entry_id: str = "",
) -> Execution:
    modules = _modules(files)
    roots = _roots(modules)
    entries = [root.entry for root in roots]
    if not roots:
        return Execution(entries=[], entry=None, steps=[])
    root = next((item for item in roots if item.entry.id == entry_id), roots[0])

    def export(path: str, name: str, hops: int = 4) -> Key | None:
        """Follow `from x import name` chains until the file that really defines name."""
        module = modules.get(path)
        if module is None:
            return None
        if name in module.defs:
            return path, name
        binding = bindings.get(path, {}).get(name)
        if binding and binding[1] is not None and hops:
            return export(binding[0], binding[1], hops - 1)
        return None

    def resolve_name(name: str, path: str) -> Key | None:
        if name in modules[path].defs:
            return path, name
        binding = bindings.get(path, {}).get(name)
        return export(binding[0], binding[1]) if binding and binding[1] is not None else None

    def resolve(call: ast.Call, path: str, owner: str, aliases: dict[str, list[str]]) -> list[Key]:
        found = resolve_one(call, path, owner)
        if found is not None:
            return [found]
        func = call.func
        if isinstance(func, ast.Name):
            keys = [resolve_name(name, path) for name in aliases.get(func.id, [])]
            return [key for index, key in enumerate(keys) if key is not None and key not in keys[:index]]
        return []

    def resolve_one(call: ast.Call, path: str, owner: str) -> Key | None:
        module = modules[path]
        local = bindings.get(path, {})
        func = call.func
        if isinstance(func, ast.Name):
            return resolve_name(func.id, path)
        if not (isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name)):
            return None
        base, attribute = func.value.id, func.attr
        if base in {"self", "cls"} and owner and attribute in module.methods.get(owner, {}):
            return path, f"{owner}.{attribute}"
        if base in module.methods and attribute in module.methods[base]:
            return path, f"{base}.{attribute}"
        if base in local:
            target, original = local[base]
            if original is None:
                return export(target, attribute)
            found = export(target, original)
            if found and attribute in modules[found[0]].methods.get(found[1], {}):
                return found[0], f"{found[1]}.{attribute}"
        return None

    def definition(key: Key) -> tuple[Definition, str, str]:
        path, name = key
        module = modules[path]
        if "." in name:
            owner, method = name.split(".", 1)
            return module.methods[owner][method], "method", owner
        node = module.defs[name]
        return node, "class" if isinstance(node, ast.ClassDef) else "function", ""

    steps: list[FlowStep] = []
    seen: set[Key] = set()
    truncated = False

    def add(depth: int, key: Key, caller_path: str, caller: str, call_line: int) -> tuple[bool, list[ast.stmt], str]:
        """Records a step; returns whether it was added, the body to walk next and the owning class."""
        nonlocal truncated
        if len(steps) >= MAX_STEPS:
            truncated = True
            return False, [], ""
        node, kind, owner = definition(key)
        repeated = key in seen
        body: list[ast.stmt] = []
        if not repeated and depth < MAX_DEPTH:
            if isinstance(node, ast.ClassDef):
                init = modules[key[0]].methods.get(node.name, {}).get("__init__")
                body, owner = (init.body if init else []), node.name
            else:
                body = node.body
        steps.append(FlowStep(
            index=len(steps) + 1, depth=depth, path=key[0], name=key[1] if kind != "class" else key[1],
            kind=kind, start=node.lineno, end=_end(node), caller_path=caller_path, caller=caller,
            call_line=call_line, doc=_doc(node), repeated=repeated,
        ))
        seen.add(key)
        return True, body, owner

    def walk(body: list[ast.stmt], path: str, owner: str, depth: int, caller: str, stack: tuple[Key, ...]) -> None:
        aliases = _aliases(body)
        for call in _calls(body):
            for key in resolve(call, path, owner, aliases):
                if len(steps) >= MAX_STEPS:
                    truncated_now()
                    return
                if key in stack:
                    continue
                added, inner, inner_owner = add(depth, key, path, caller, call.lineno)
                if added and inner:
                    walk(inner, key[0], inner_owner, depth + 1, key[1], (*stack, key))

    def truncated_now() -> None:
        nonlocal truncated
        truncated = True

    steps.append(FlowStep(index=1, depth=0, path=root.path, name=root.name or "<запуск>", kind="entry",
                          start=root.start, end=root.end, doc=_doc(modules[root.path].tree) if not root.name else ""))
    start_key = (root.path, root.name) if root.name else None
    if start_key:
        seen.add(start_key)
    walk(root.body, root.path, "", 1, root.name or "запуск", (start_key,) if start_key else ())
    return Execution(entries=entries, entry=root.entry, steps=steps, truncated=truncated)
