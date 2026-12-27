import re
import sqlite3
from collections.abc import Iterable
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from pydantic import TypeAdapter

from codemap.chunking import physical_lines as physical_lines, source_chunks
from codemap.repository import MARKDOWN_SUFFIXES, SourceFile


BASE_CLASS = re.compile(r"^[ \t]*class[ \t]+[^\W\d]\w*\([ \t]*([^\W\d]\w*)", re.MULTILINE)
CHUNK_FORMAT = 1
SEARCH_LIMIT = 8


@dataclass(frozen=True)
class Snapshot:
    repository: str
    sha: str
    paths: list[str]
    selected_file: SourceFile | None


@dataclass(frozen=True)
class SnapshotSummary:
    repository: str
    sha: str
    active: bool


@dataclass(frozen=True)
class SearchChunk:
    id: int
    path: str
    start_line: int
    end_line: int
    text: str


@dataclass(frozen=True)
class SourceRange:
    path: str
    start_line: int
    end_line: int


@dataclass(frozen=True)
class HistoryEntry:
    id: int
    question: str
    answer: str | None
    sources: list[SourceRange]
    trace: str | None = None


@dataclass(frozen=True)
class MapGroup:
    name: str
    description: str
    sources: list[SourceRange]


SOURCE_RANGES = TypeAdapter(list[SourceRange])
MAP_GROUPS = TypeAdapter(list[MapGroup])


class StaleSnapshot(Exception):
    pass


def search_terms(text: str) -> str:
    # Index both whole identifiers and the words inside names such as IntParamType.
    separated = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", text)
    return f"{text} {separated}" if separated != text else text


def index_files(connection: sqlite3.Connection, files: Iterable[SourceFile]) -> None:
    connection.executemany(
        "INSERT INTO source_chunk (path, start_line, end_line, source, terms) VALUES (?, ?, ?, ?, ?)",
        (
            (file.path, start, end, text, search_terms(text))
            for file in files
            for start, end, text in source_chunks(file.path, file.text)
        ),
    )


def connect(database: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize(database: Path) -> None:
    database.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(database)) as connection, connection:
        connection.executescript("""
            BEGIN IMMEDIATE;
            CREATE TABLE IF NOT EXISTS snapshot (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                repository TEXT NOT NULL,
                sha TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS source_file (
                snapshot_id INTEGER NOT NULL REFERENCES snapshot(id) ON DELETE CASCADE,
                path TEXT NOT NULL,
                source TEXT NOT NULL,
                PRIMARY KEY (snapshot_id, path)
            );
            CREATE TABLE IF NOT EXISTS snapshot_archive (
                id INTEGER PRIMARY KEY,
                repository TEXT NOT NULL,
                sha TEXT NOT NULL,
                UNIQUE (repository, sha)
            );
            CREATE TABLE IF NOT EXISTS archived_source (
                archive_id INTEGER NOT NULL REFERENCES snapshot_archive(id) ON DELETE CASCADE,
                position INTEGER NOT NULL,
                path TEXT NOT NULL,
                source TEXT NOT NULL,
                PRIMARY KEY (archive_id, path)
            );
            CREATE VIRTUAL TABLE IF NOT EXISTS source_chunk USING fts5(
                path UNINDEXED,
                start_line UNINDEXED,
                end_line UNINDEXED,
                source UNINDEXED,
                terms
            );
            CREATE TABLE IF NOT EXISTS source_chunk_format (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                version INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS question_history (
                id INTEGER PRIMARY KEY,
                repository TEXT NOT NULL,
                sha TEXT NOT NULL,
                question TEXT NOT NULL,
                answer TEXT,
                sources TEXT NOT NULL,
                trace TEXT
            );
            CREATE INDEX IF NOT EXISTS history_by_snapshot ON question_history(repository, sha, id);
            CREATE TABLE IF NOT EXISTS file_insight (
                repository TEXT NOT NULL,
                sha TEXT NOT NULL,
                path TEXT NOT NULL,
                insight TEXT NOT NULL,
                PRIMARY KEY (repository, sha, path)
            );
            CREATE TABLE IF NOT EXISTS graph_overview (
                repository TEXT NOT NULL,
                sha TEXT NOT NULL,
                overview TEXT NOT NULL,
                PRIMARY KEY (repository, sha)
            );
            CREATE TABLE IF NOT EXISTS model_answer (
                request_hash TEXT PRIMARY KEY,
                answer TEXT NOT NULL,
                repository TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS model_usage (
                request TEXT NOT NULL,
                model TEXT NOT NULL,
                requests INTEGER NOT NULL,
                retries INTEGER NOT NULL,
                input_tokens INTEGER NOT NULL,
                cached_tokens INTEGER NOT NULL,
                output_tokens INTEGER NOT NULL,
                PRIMARY KEY (request, model)
            );
            CREATE TABLE IF NOT EXISTS app_setting (
                name TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS repository_map (
                repository TEXT NOT NULL,
                sha TEXT NOT NULL,
                groups TEXT NOT NULL,
                PRIMARY KEY (repository, sha)
            );
        """)
        columns = {row[1] for row in connection.execute("PRAGMA table_info(question_history)")}
        if "trace" not in columns:
            connection.execute("ALTER TABLE question_history ADD COLUMN trace TEXT")
        if "repository" not in {row[1] for row in connection.execute("PRAGMA table_info(model_answer)")}:
            connection.execute("ALTER TABLE model_answer ADD COLUMN repository TEXT NOT NULL DEFAULT ''")
        version = connection.execute("SELECT version FROM source_chunk_format WHERE id = 1").fetchone()
        if version != (CHUNK_FORMAT,) or connection.execute("SELECT 1 FROM source_chunk LIMIT 1").fetchone() is None:
            connection.execute("DELETE FROM source_chunk")
            files = connection.execute("SELECT path, source FROM source_file WHERE snapshot_id = 1 ORDER BY rowid")
            index_files(connection, (SourceFile(*row) for row in files))
            connection.execute("INSERT OR REPLACE INTO source_chunk_format (id, version) VALUES (1, ?)", (CHUNK_FORMAT,))


def _active_identity(connection: sqlite3.Connection) -> tuple[str, str] | None:
    return connection.execute("SELECT repository, sha FROM snapshot WHERE id = 1").fetchone()


def require_snapshot(connection: sqlite3.Connection, repository: str, sha: str) -> None:
    if _active_identity(connection) != (repository, sha):
        raise StaleSnapshot


def check_snapshot(database: Path, repository: str, sha: str) -> None:
    with closing(connect(database)) as connection:
        require_snapshot(connection, repository, sha)


def save_question(
    database: Path, repository: str, sha: str, question: str, answer: str | None, sources: list[SourceRange],
    trace: str | None = None,
) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        require_snapshot(connection, repository, sha)
        connection.execute("""
            INSERT INTO question_history (repository, sha, question, answer, sources, trace)
            VALUES (?, ?, ?, ?, ?, ?)
            """, (repository, sha, question, answer, SOURCE_RANGES.dump_json(sources).decode("utf-8"), trace))


def question_history(database: Path, repository: str, sha: str) -> list[HistoryEntry]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        return [
            HistoryEntry(id, question, answer, SOURCE_RANGES.validate_json(sources), trace)
            for id, question, answer, sources, trace in connection.execute("""
                SELECT id, question, answer, sources, trace FROM question_history
                WHERE repository = ? AND sha = ? ORDER BY id
                """, (repository, sha))
        ]


def read_map(connection: sqlite3.Connection, repository: str, sha: str) -> list[MapGroup] | None:
    row = connection.execute(
        "SELECT groups FROM repository_map WHERE repository = ? AND sha = ?", (repository, sha),
    ).fetchone()
    return MAP_GROUPS.validate_json(row[0]) if row else None


def saved_map(database: Path, repository: str, sha: str) -> list[MapGroup] | None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        return read_map(connection, repository, sha)


def save_map(
    database: Path, repository: str, sha: str, groups: list[MapGroup], *, replace: bool = False,
) -> list[MapGroup]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        require_snapshot(connection, repository, sha)
        existing = None if replace else read_map(connection, repository, sha)
        if existing is not None:
            return existing
        connection.execute(
            "INSERT OR REPLACE INTO repository_map (repository, sha, groups) VALUES (?, ?, ?)",
            (repository, sha, MAP_GROUPS.dump_json(groups).decode("utf-8")),
        )
        return groups


def matching_chunks(connection: sqlite3.Connection, query: str, limit: int) -> list[SearchChunk]:
    return [
        SearchChunk(*row)
        for row in connection.execute("""
            SELECT rowid, path, start_line, end_line, source
            FROM source_chunk
            WHERE source_chunk MATCH ?
            ORDER BY bm25(source_chunk), rowid
            LIMIT ?
            """, (query, limit))
    ]


def search_snapshot(
    database: Path, repository: str, sha: str, query: str, *, limit: int = SEARCH_LIMIT, include_bases: bool = True,
) -> list[SearchChunk]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        if not query:
            return []
        chunks = matching_chunks(connection, query, limit)
        if not include_bases:
            return chunks
        # Include inherited implementations when the best hit only configures a base class.
        bases = dict.fromkeys(
            name for chunk in chunks[:3] if chunk.path.lower().endswith(".py")
            for name in BASE_CLASS.findall(chunk.text) if name not in {"object", "type"}
        )
        if not bases:
            return chunks
        definitions = " OR ".join(f'"class {name}"' for name in list(bases)[:4])
        linked = matching_chunks(connection, definitions, 3)
        ranked = dict.fromkeys([*chunks[:4], *linked, *chunks[4:]])
        return list(ranked)[:limit]


def snapshot_paths(database: Path, repository: str, sha: str) -> list[str]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        return [row[0] for row in connection.execute("SELECT DISTINCT path FROM source_chunk ORDER BY path")]


def chunks_for_paths(
    database: Path, repository: str, sha: str, paths: list[str], per_path: int, query: str = "",
) -> list[SearchChunk]:
    """До per_path фрагментов каждого файла: сначала подходящие к query, затем начало файла.

    Файлы чередуются: если места не хватит, от каждого останется самое подходящее.
    """
    columns = "SELECT rowid, path, start_line, end_line, source FROM source_chunk WHERE path = ?"
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        found = []
        for path in paths:
            rows = connection.execute(
                f"{columns} AND source_chunk MATCH ? ORDER BY bm25(source_chunk), rowid LIMIT ?", (path, query, per_path),
            ).fetchall() if query else []
            rows += connection.execute(f"{columns} ORDER BY rowid LIMIT ?", (path, per_path))
            found.append([SearchChunk(*row) for row in dict.fromkeys(rows)][:per_path])
    return [chunks[place] for place in range(per_path) for chunks in found if place < len(chunks)]


def chunks_for_range(
    database: Path, repository: str, sha: str, path: str, start_line: int, end_line: int, *, limit: int = 3,
) -> list[SearchChunk]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        low, high = (start_line, end_line) if start_line <= end_line else (end_line, start_line)
        return [
            SearchChunk(*row)
            for row in connection.execute("""
                SELECT rowid, path, start_line, end_line, source
                FROM source_chunk
                WHERE path = ? AND end_line >= ? AND start_line <= ?
                ORDER BY rowid LIMIT ?
                """, (path, low, high, limit))
        ]


def all_search_chunks(database: Path, repository: str, sha: str) -> list[SearchChunk]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        return [SearchChunk(*row) for row in connection.execute("""
            SELECT rowid, path, start_line, end_line, source FROM source_chunk ORDER BY rowid
            """)]


def map_chunks(database: Path, repository: str, sha: str) -> list[SearchChunk]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        opening = [
            SearchChunk(*row)
            for row in connection.execute("""
                SELECT rowid, path, start_line, end_line, source
                FROM source_chunk
                WHERE rowid IN (SELECT MIN(rowid) FROM source_chunk GROUP BY path)
                ORDER BY CASE
                    WHEN lower(path) = 'pyproject.toml' THEN 1
                    WHEN lower(path) GLOB '*test*.py' THEN 2
                    WHEN lower(path) GLOB '*.py' THEN 0
                    ELSE 3
                END, length(path), path
                LIMIT 10
                """)
        ]
        opening_ids = {chunk.id for chunk in opening}
        definitions = {}
        for row in connection.execute("""
            SELECT rowid, path, start_line, end_line, source
            FROM source_chunk
            WHERE source_chunk MATCH '"def" OR "class"' AND lower(path) GLOB '*.py'
            ORDER BY bm25(source_chunk), rowid
            LIMIT 32
            """):
            chunk = SearchChunk(*row)
            if chunk.id not in opening_ids:
                definitions.setdefault(chunk.path, chunk)
        candidates = [*opening, *list(definitions.values())[:4]]

    excerpts = []
    for chunk in candidates:
        excerpt = []
        remaining = 1200
        for line in chunk.text.split("\n"):
            line = line[:180] + ("…" if len(line) > 180 else "")
            if len(line) > remaining:
                break
            excerpt.append(line)
            remaining -= len(line) + 1
        if any(line.strip() for line in excerpt):
            end_line = chunk.start_line + len(excerpt) - 1
            excerpts.append(SearchChunk(chunk.id, chunk.path, chunk.start_line, end_line, "\n".join(excerpt)))
    return excerpts


def active_snapshot(database: Path, selected_path: str | None = None) -> Snapshot | None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        identity = _active_identity(connection)
        if identity is None:
            return None
        rows = connection.execute("SELECT path FROM source_file WHERE snapshot_id = 1 ORDER BY path")
        paths = [row[0] for row in rows]
        selected_file = None
        if paths:
            if selected_path not in paths:
                selected_path = next(
                    (path for path in paths if "/" not in path and path.partition(".")[0].lower() == "readme"),
                    None,
                )
            if selected_path is None:
                selected_path = next((path for path in paths if path.lower().endswith(".py")), paths[0])
            (source,) = connection.execute(
                "SELECT source FROM source_file WHERE snapshot_id = 1 AND path = ?", (selected_path,)
            ).fetchone()
            selected_file = SourceFile(selected_path, source)
        return Snapshot(*identity, paths=paths, selected_file=selected_file)


def snapshot_python_files(database: Path, repository: str, sha: str) -> list[SourceFile]:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        return [SourceFile(*row) for row in connection.execute("""
            SELECT path, source FROM source_file
            WHERE snapshot_id = 1 AND lower(path) GLOB '*.py'
            ORDER BY path
            """)]


def snapshot_readme(database: Path, repository: str, sha: str) -> str:
    """Текст README из корня снимка или пустая строка."""
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        row = connection.execute("""
            SELECT source FROM source_file
            WHERE snapshot_id = 1 AND instr(path, '/') = 0
              AND (lower(path) = 'readme' OR lower(path) GLOB 'readme.*')
            ORDER BY path
            """).fetchone()
        return row[0] if row else ""


def app_setting(database: Path, name: str) -> str | None:
    with closing(connect(database)) as connection, connection:
        row = connection.execute("SELECT value FROM app_setting WHERE name = ?", (name,)).fetchone()
        return row[0] if row else None


def save_app_setting(database: Path, name: str, value: str) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        connection.execute(
            "INSERT INTO app_setting(name, value) VALUES (?, ?) "
            "ON CONFLICT(name) DO UPDATE SET value = excluded.value", (name, value),
        )


def saved_insight(database: Path, repository: str, sha: str, path: str) -> str | None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        row = connection.execute(
            "SELECT insight FROM file_insight WHERE repository = ? AND sha = ? AND path = ?", (repository, sha, path),
        ).fetchone()
        return row[0] if row else None


def save_insight(database: Path, repository: str, sha: str, path: str, insight: str) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        require_snapshot(connection, repository, sha)
        connection.execute(
            "INSERT OR REPLACE INTO file_insight (repository, sha, path, insight) VALUES (?, ?, ?, ?)",
            (repository, sha, path, insight),
        )


def saved_model_answer(database: Path, request_hash: str) -> str | None:
    with closing(connect(database)) as connection:
        row = connection.execute("SELECT answer FROM model_answer WHERE request_hash = ?", (request_hash,)).fetchone()
        return row[0] if row else None


MODEL_ANSWER_LIMIT = 2000


def save_model_answers(database: Path, repository: str, answers: dict[str, str]) -> None:
    with closing(connect(database)) as connection, connection:
        connection.executemany(
            "INSERT OR REPLACE INTO model_answer (request_hash, answer, repository) VALUES (?, ?, ?)",
            [(request_hash, answer, repository) for request_hash, answer in answers.items()],
        )
        # A replaced row gets a new rowid, so the smallest ones are the answers written longest ago.
        connection.execute(
            "DELETE FROM model_answer WHERE rowid <= (SELECT max(rowid) FROM model_answer) - ?", (MODEL_ANSWER_LIMIT,),
        )


def add_usage(
    database: Path, request: str, model: str, *, requests: int = 0, retries: int = 0,
    input_tokens: int = 0, cached_tokens: int = 0, output_tokens: int = 0,
) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("""
            INSERT INTO model_usage (request, model, requests, retries, input_tokens, cached_tokens, output_tokens)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (request, model) DO UPDATE SET
                requests = requests + excluded.requests, retries = retries + excluded.retries,
                input_tokens = input_tokens + excluded.input_tokens, cached_tokens = cached_tokens + excluded.cached_tokens,
                output_tokens = output_tokens + excluded.output_tokens
            """, (request, model, requests, retries, input_tokens, cached_tokens, output_tokens))


def model_usage(database: Path) -> list[dict]:
    """Расход токенов по видам запросов и моделям, самые дорогие первыми. input_tokens включает cached_tokens."""
    with closing(connect(database)) as connection:
        connection.row_factory = sqlite3.Row
        return [dict(row) for row in connection.execute(
            "SELECT * FROM model_usage ORDER BY input_tokens + output_tokens DESC, request, model",
        )]


def saved_graph_overview(database: Path, repository: str, sha: str) -> str | None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN")
        require_snapshot(connection, repository, sha)
        row = connection.execute(
            "SELECT overview FROM graph_overview WHERE repository = ? AND sha = ?", (repository, sha),
        ).fetchone()
        return row[0] if row else None


def save_graph_overview(database: Path, repository: str, sha: str, overview: str) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        require_snapshot(connection, repository, sha)
        connection.execute(
            "INSERT OR REPLACE INTO graph_overview (repository, sha, overview) VALUES (?, ?, ?)",
            (repository, sha, overview),
        )


def list_snapshots(database: Path) -> list[SnapshotSummary]:
    with closing(connect(database)) as connection:
        return [
            SnapshotSummary(repository, sha, bool(active))
            for repository, sha, active, _ in connection.execute("""
                SELECT repository, sha, 1 AS active, id FROM snapshot
                UNION ALL
                SELECT repository, sha, 0, id FROM snapshot_archive
                ORDER BY active DESC, id DESC
                """)
        ]


def _new_markdown_files(files: list[SourceFile], saved_paths: Iterable[tuple[str]]) -> list[SourceFile]:
    saved = {path for (path,) in saved_paths}
    return [file for file in files if PurePosixPath(file.path).suffix.lower() in MARKDOWN_SUFFIXES and file.path not in saved]


def _extend_active_markdown(connection: sqlite3.Connection, files: list[SourceFile]) -> None:
    missing = _new_markdown_files(files, connection.execute("SELECT path FROM source_file WHERE snapshot_id = 1"))
    if missing:
        connection.executemany(
            "INSERT INTO source_file (snapshot_id, path, source) VALUES (1, ?, ?)",
            ((file.path, file.text) for file in missing),
        )
        index_files(connection, missing)


def cache_snapshot(database: Path, repository: str, sha: str, files: list[SourceFile]) -> None:
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        if _active_identity(connection) == (repository, sha):
            _extend_active_markdown(connection, files)
            return
        archive = connection.execute("""
            INSERT INTO snapshot_archive (repository, sha) VALUES (?, ?)
            ON CONFLICT (repository, sha) DO NOTHING RETURNING id
            """, (repository, sha)).fetchone()
        position = 0
        if archive is None:
            archive = connection.execute(
                "SELECT id FROM snapshot_archive WHERE repository = ? AND sha = ?", (repository, sha),
            ).fetchone()
            files = _new_markdown_files(files, connection.execute(
                "SELECT path FROM archived_source WHERE archive_id = ?", archive,
            ))
            if not files:
                return
            (position,) = connection.execute(
                "SELECT COALESCE(MAX(position) + 1, 0) FROM archived_source WHERE archive_id = ?", archive,
            ).fetchone()
        connection.executemany(
            "INSERT INTO archived_source (archive_id, position, path, source) VALUES (?, ?, ?, ?)",
            ((archive[0], index, file.path, file.text) for index, file in enumerate(files, position)),
        )


def _replace_active_snapshot(
    connection: sqlite3.Connection, identity: tuple[str, str], files: list[SourceFile],
    active: tuple[str, str] | None,
) -> None:
    if active is not None:
        connection.execute("DELETE FROM snapshot_archive WHERE repository = ? AND sha = ?", active)
        archive_id = connection.execute(
            "INSERT INTO snapshot_archive (repository, sha) VALUES (?, ?)", active,
        ).lastrowid
        # Preserve file order so FTS row IDs and tie-breaking are stable when reopening the snapshot.
        connection.execute("""
            INSERT INTO archived_source (archive_id, position, path, source)
            SELECT ?, rowid, path, source FROM source_file WHERE snapshot_id = 1
            """, (archive_id,))
    connection.execute("DELETE FROM source_chunk")
    connection.execute("DELETE FROM snapshot WHERE id = 1")
    connection.execute("INSERT INTO snapshot (id, repository, sha) VALUES (1, ?, ?)", identity)
    connection.executemany(
        "INSERT INTO source_file (snapshot_id, path, source) VALUES (1, ?, ?)",
        ((file.path, file.text) for file in files),
    )
    index_files(connection, files)
    connection.execute("DELETE FROM snapshot_archive WHERE repository = ? AND sha = ?", identity)


def save_snapshot(database: Path, repository: str, sha: str, files: list[SourceFile]) -> None:
    identity = (repository, sha)
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        active = _active_identity(connection)
        if active != identity:
            _replace_active_snapshot(connection, identity, files, active)
        else:
            _extend_active_markdown(connection, files)


def activate_snapshot(database: Path, repository: str, sha: str) -> None:
    identity = (repository, sha)
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        active = _active_identity(connection)
        if active == identity:
            return
        archive = connection.execute(
            "SELECT id FROM snapshot_archive WHERE repository = ? AND sha = ?", identity,
        ).fetchone()
        if archive is None:
            raise StaleSnapshot
        files = [
            SourceFile(*row) for row in connection.execute("""
                SELECT path, source FROM archived_source WHERE archive_id = ? ORDER BY position
                """, archive)
        ]
        _replace_active_snapshot(connection, identity, files, active)


def delete_archived_snapshot(database: Path, repository: str, sha: str) -> None:
    identity = (repository, sha)
    with closing(connect(database)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        removed = connection.execute("DELETE FROM snapshot_archive WHERE repository = ? AND sha = ?", identity)
        if removed.rowcount == 0:
            raise StaleSnapshot
        connection.execute("DELETE FROM question_history WHERE repository = ? AND sha = ?", identity)
        connection.execute("DELETE FROM repository_map WHERE repository = ? AND sha = ?", identity)
        connection.execute("DELETE FROM file_insight WHERE repository = ? AND sha = ?", identity)
        connection.execute("DELETE FROM graph_overview WHERE repository = ? AND sha = ?", identity)
        # Other commits of the repository still use its answers. Rows without a name were written before it was kept.
        connection.execute("""
            DELETE FROM model_answer WHERE repository IN (?1, '')
            AND NOT EXISTS (SELECT 1 FROM snapshot WHERE repository = ?1)
            AND NOT EXISTS (SELECT 1 FROM snapshot_archive WHERE repository = ?1)
            """, (repository,))
