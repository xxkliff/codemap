"""ИИ-разбор графа импортов: названия файлов, роли по смыслу, группы и порядок чтения.

Роль файла определяется по его коду, а не по месту в графе импортов: файл с ошибками или отчётами
подключают многие, но основой проекта он от этого не становится.
"""
import ast
from collections import Counter
from pathlib import PurePosixPath

from pydantic import BaseModel, field_validator

from codemap import dependencies, qa
from codemap.guide import _is_test
from codemap.repository import SourceFile
from codemap.storage import physical_lines

# Модель получает не больше стольких файлов (самые подключаемые); остальные попадают в общую группу.
AI_FILE_LIMIT = 150
# Блок крупнее этого на карте уже не обозрим, а модель не всегда держит такой размер: он делится по папкам.
BLOCK_LIMIT = 30
FOLDER_BLOCK = 5  # папка с меньшим числом файлов своего блока не получает
TESTS_GROUP = "Тесты"
OTHER_GROUP = "Остальные файлы"


class FileRole(BaseModel):
    path: str
    name: str
    role: str


class FileGroup(BaseModel):
    name: str
    description: str
    paths: list[str]


# Raised when the AI is asked for something new, so that projects read before are read once more.
OVERVIEW_VERSION = 2 # 2: a block is described in two sentences


class GraphOverview(BaseModel):
    version: int = 1
    files: list[FileRole]
    groups: list[FileGroup]
    reading_order: list[str]

    @field_validator("groups")
    @classmethod
    def join_namesakes(cls, groups: list[FileGroup]) -> list[FileGroup]:
        """Блок ищут по названию, поэтому два блока с одним названием становятся одним."""
        joined: dict[str, FileGroup] = {}
        for group in groups:
            if first := joined.get(group.name):
                joined[group.name] = first.model_copy(update={"paths": list(dict.fromkeys(first.paths + group.paths))})
            else:
                joined[group.name] = group
        return list(joined.values())


def is_test(path: str) -> bool:
    return _is_test(PurePosixPath(path))


def module_doc(file: SourceFile) -> str:
    try:
        doc = ast.get_docstring(ast.parse(file.text)) or ""
    except (SyntaxError, RecursionError, ValueError):
        return ""
    return doc.strip().split("\n")[0][:120]


def place_missed(left: list[str], groups: list[FileGroup], edges: list[dependencies.ImportEdge]) -> list[str]:
    """Файлы, о которых ИИ не сказал (или которых не видел в большом проекте), идут в самый близкий блок.

    Ближе тот блок, с файлами которого больше импортов; соседство по папке весит меньше. Возвращает файлы без соседей.
    """
    group_of = {path: group for group in groups for path in group.paths}
    linked: dict[str, list[str]] = {path: [] for path in left}
    for edge in edges:
        if edge.source in linked:
            linked[edge.source].append(edge.target)
        if edge.target in linked:
            linked[edge.target].append(edge.source)
    folders: dict[str, Counter] = {}
    for path, group in group_of.items():
        folders.setdefault(path.rpartition("/")[0], Counter())[group.name] += 1

    waiting = list(left)
    by_name = {group.name: group for group in groups}
    # A file may be linked only to other missed files, so the passes repeat while something finds its place.
    while waiting:
        placed: list[tuple[str, FileGroup]] = []
        for path in waiting:
            votes: Counter = Counter()
            for other in linked[path]:
                if other in group_of:
                    votes[group_of[other].name] += 2
            neighbours = folders.get(path.rpartition("/")[0])
            if neighbours:
                votes[neighbours.most_common(1)[0][0]] += 1
            if votes:
                placed.append((path, by_name[votes.most_common(1)[0][0]]))
        if not placed:
            break
        for path, group in placed:
            group.paths.append(path)
            group_of[path] = group
            waiting.remove(path)
    return waiting


def split_large(groups: list[FileGroup]) -> list[FileGroup]:
    result: list[FileGroup] = []
    for group in groups:
        folders: dict[str, list[str]] = {}
        for path in group.paths:
            folders.setdefault(path.rpartition("/")[0], []).append(path)
        big = {folder: paths for folder, paths in folders.items() if len(paths) >= FOLDER_BLOCK}
        rest = [path for folder, paths in folders.items() if folder not in big for path in paths]
        if len(group.paths) <= BLOCK_LIMIT or len(big) + bool(rest) < 2:
            result.append(group)
            continue
        if rest:
            result.append(FileGroup(name=group.name, description=group.description, paths=rest))
        last = Counter(folder.rpartition("/")[2] for folder in big)
        for folder in sorted(big):
            short = folder.rpartition("/")[2]
            label = (short if last[short] == 1 else folder) or "корень"
            about = f"Часть блока «{group.name}»: {f'файлы папки {folder}' if folder else 'файлы в корне проекта'}."
            result.append(FileGroup(name=f"{group.name} · {label}", description=about, paths=big[folder]))
    return result


def build_overview(files: list[SourceFile], edges: list[dependencies.ImportEdge]) -> GraphOverview:
    code = [file for file in files if not is_test(file.path)]
    tests = [file.path for file in files if is_test(file.path)]
    imported_by = Counter(edge.target for edge in edges)
    imports: dict[str, list[str]] = {file.path: [] for file in files}
    for edge in edges:
        imports.setdefault(edge.source, []).append(edge.target)

    # Too large a project: the model sees the most used files, the rest are grouped without its help.
    chosen = sorted(sorted(code, key=lambda file: (-imported_by[file.path], file.path))[:AI_FILE_LIMIT],
                    key=lambda file: file.path)
    index = {file.path: number for number, file in enumerate(chosen)}
    described = [
        {
            "i": index[file.path], "path": file.path, "doc": module_doc(file),
            "symbols": [symbol.name for symbol in dependencies.top_level_symbols(file)[:6]],
            "imports": len(set(imports[file.path])), "imported_by": imported_by[file.path],
            "links": sorted({index[target] for target in imports[file.path] if target in index}),
        }
        for file in chosen
    ]
    result = qa.explain_graph(described) if described else None

    roles: list[FileRole] = []
    groups: list[FileGroup] = []
    placed: set[str] = set()
    if result is not None:
        named: set[str] = set()
        for item in result.files:
            if item.i >= len(chosen) or chosen[item.i].path in named:
                continue  # a number the model invented, or a second answer for the same file
            named.add(chosen[item.i].path)
            roles.append(FileRole(path=chosen[item.i].path, name=item.name, role=item.role))
        for group in result.groups:
            members = [chosen[number].path for number in dict.fromkeys(group.files)
                       if number < len(chosen) and chosen[number].path not in placed]
            if members:
                placed.update(members)
                groups.append(FileGroup(name=group.name, description=group.description, paths=members))
        if not groups:
            raise qa.InvalidModelResponse
    left = [file.path for file in code if file.path not in placed]
    left = place_missed(left, groups, edges)
    if left:
        groups.append(FileGroup(name=OTHER_GROUP, description="Файлы, которые ИИ не успел разобрать.", paths=left))
    if tests:
        groups.append(FileGroup(name=TESTS_GROUP, description="Проверяют работу остальных файлов.", paths=tests))

    order = [chosen[number].path for number in dict.fromkeys(result.reading_order) if number < len(chosen)] if result else []
    return GraphOverview(version=OVERVIEW_VERSION, files=roles, groups=split_large(groups), reading_order=order)


def describe_block(
    overview: GraphOverview, group: FileGroup, files: list[SourceFile], edges: list[dependencies.ImportEdge],
) -> qa.ModelBlockInsight:
    """Спрашивает ИИ об одном блоке: названия и первые строки описаний его файлов и связи с другими блоками."""
    by_path = {file.path: file for file in files}
    names = {item.path: item.name for item in overview.files}
    block_of = {path: item.name for item in overview.groups for path in item.paths}
    records = [
        {
            "path": path, "name": names.get(path, ""), "doc": module_doc(by_path[path]),
            "symbols": [symbol.name for symbol in dependencies.top_level_symbols(by_path[path])][:10],
        }
        for path in group.paths if path in by_path
    ]

    def joined(mine: str, other: str) -> list[dict]:
        found: dict[str, list[str]] = {}
        for edge in edges:
            here, there = block_of.get(getattr(edge, mine)), block_of.get(getattr(edge, other))
            if here == group.name and there is not None and there != group.name:
                found.setdefault(there, []).extend(edge.names)
        return [
            {"block": block, "imports": len(taken), "names": list(dict.fromkeys(taken))[:8]}
            for block, taken in sorted(found.items(), key=lambda item: -len(item[1]))
        ]

    return qa.explain_block(group.name, group.description, records, joined("source", "target"), joined("target", "source"))


# How much of the code around an arrow is shown to the model.
EDGE_USE_LIMIT = 15
EDGE_DEFINITION_LIMIT = 6
EDGE_DEFINITION_LINES = 20
LINK_IMPORT_LIMIT = 40
LINK_LINE_LIMIT = 3


def describe_edge(
    overview: GraphOverview | None, edge: dependencies.ImportEdge, source: SourceFile, target: SourceFile,
) -> qa.ModelLinkInsight:
    """Asks the AI why one file takes names from another: it sees the lines where they are used and how they begin."""
    titles = {item.path: item.name for item in overview.files} if overview else {}
    code = dependencies.edge_code(source, target, edge.names)
    uses = [
        {"owner": use.owner, "name": use.name, "code": code.source_lines[use.line - 1].strip()}
        for use in edge.uses[:EDGE_USE_LIMIT] if use.line <= len(code.source_lines)
    ]
    definitions = [
        {"name": item.name, "code": "\n".join(code.target_lines[item.start - 1:min(item.end, item.start - 1 + EDGE_DEFINITION_LINES)])}
        for item in code.definitions[:EDGE_DEFINITION_LIMIT]
    ]
    side = lambda file: {"path": file.path, "name": titles.get(file.path, ""), "doc": module_doc(file)}
    insight = qa.explain_edge(side(source), side(target), edge.names, uses, definitions)
    known = set(edge.names) | {use.name for use in edge.uses}
    if known: # names the model made up are dropped
        insight = insight.model_copy(update={"items": [item for item in insight.items if item.title.removesuffix("()") in known]})
    return insight


def describe_link(
    overview: GraphOverview, source: FileGroup, target: FileGroup, edges: list[dependencies.ImportEdge],
    files: dict[str, SourceFile],
) -> qa.ModelLinkInsight | None:
    """Asks the AI why one block takes code from another; None when no file of the first imports the second."""
    titles = {item.path: item.name for item in overview.files}
    def used_in(edge: dependencies.ImportEdge) -> list[str]:
        # Without the calling lines the model guesses what one block hands to the other.
        lines = physical_lines(files[edge.source].text)
        return [lines[use.line - 1].strip() for use in edge.uses[:LINK_LINE_LIMIT] if use.line <= len(lines)]

    imports = [
        {
            "source": edge.source, "source_name": titles.get(edge.source, ""),
            "target": edge.target, "target_name": titles.get(edge.target, ""), "names": edge.names[:8],
            "lines": used_in(edge),
        }
        for edge in edges if edge.source in source.paths and edge.target in target.paths
    ]
    if not imports:
        return None
    side = lambda group: {"block": group.name, "description": group.description}
    return qa.explain_link(side(source), side(target), imports[:LINK_IMPORT_LIMIT])
