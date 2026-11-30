from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from codemap import dependencies, qa, storage
from codemap.semantic import EmbeddingUnavailable as EmbeddingUnavailable
from codemap.semantic import semantic_search


SearchMode = Literal["text", "semantic", "hybrid", "graph"]
RRF_K = 60
CANDIDATE_LIMIT = storage.SEARCH_LIMIT * 4
GRAPH_SEEDS = 3
GRAPH_NEIGHBORS = 3
GRAPH_IMPORT_WEIGHT = 0.94
GRAPH_MODULE_WEIGHT = 0.90


@dataclass(frozen=True)
class Retrieval:
    hits: list[storage.SearchChunk]
    mode_used: SearchMode
    fallback: bool = False


def _rank(scores: dict[storage.SearchChunk, float]) -> list[storage.SearchChunk]:
    return sorted(scores, key=lambda chunk: (-scores[chunk], chunk.id))


def _boost_neighbors(
    database: Path, repository: str, sha: str, scores: dict[storage.SearchChunk, float],
) -> None:
    ranked = _rank(scores)
    anchors = {}
    best_by_path = {}
    for chunk in ranked:
        best_by_path.setdefault(chunk.path, chunk)
    for chunk in ranked[:storage.SEARCH_LIMIT]:
        if chunk.path.lower().endswith(".py"):
            anchors.setdefault(chunk.path, chunk)
        if len(anchors) == GRAPH_SEEDS:
            break
    if not anchors:
        return

    files = storage.snapshot_python_files(database, repository, sha)
    edges = [edge for edge in dependencies.import_edges(files) if edge.source in anchors or edge.target in anchors]
    if not edges:
        return
    chunks_by_path = defaultdict(list)
    for chunk in storage.all_search_chunks(database, repository, sha):
        chunks_by_path[chunk.path].append(chunk)

    bonuses: dict[storage.SearchChunk, float] = {}

    def covers_import(chunk: storage.SearchChunk, edge: dependencies.ImportEdge) -> bool:
        return any(chunk.start_line <= line <= chunk.end_line for line in edge.lines)

    for edge in edges:
        anchor = anchors.get(edge.source)
        targets = chunks_by_path[edge.target]
        if anchor is not None and targets:
            neighbor = best_by_path.get(edge.target, targets[0])
            weight = GRAPH_IMPORT_WEIGHT if covers_import(anchor, edge) else GRAPH_MODULE_WEIGHT
            bonuses[neighbor] = max(bonuses.get(neighbor, 0), weight * scores[anchor])

        anchor = anchors.get(edge.target)
        if anchor is not None:
            neighbor = next((chunk for chunk in chunks_by_path[edge.source] if covers_import(chunk, edge)), None)
            if neighbor is not None:
                bonuses[neighbor] = max(bonuses.get(neighbor, 0), GRAPH_IMPORT_WEIGHT * scores[anchor])

    # Neighbors use a discounted anchor score and compete inside the same output budget.
    neighbors = sorted(bonuses, key=lambda chunk: (-bonuses[chunk], -scores.get(chunk, 0), chunk.id))
    for chunk in neighbors[:GRAPH_NEIGHBORS]:
        scores[chunk] = max(scores.get(chunk, 0), bonuses[chunk])


def find(
    database: Path, repository: str, sha: str, query: str, *, mode: SearchMode = "text", extra: list[str] | None = None,
) -> list[storage.SearchChunk]:
    if mode == "semantic":
        return semantic_search(database, repository, sha, query)
    if mode == "text":
        return storage.search_snapshot(database, repository, sha, qa.search_query(query, extra or ()))

    text = storage.search_snapshot(
        database, repository, sha, qa.search_query(query, extra or ()), limit=CANDIDATE_LIMIT, include_bases=False,
    )
    semantic = semantic_search(database, repository, sha, query, limit=CANDIDATE_LIMIT)
    scores: dict[storage.SearchChunk, float] = defaultdict(float)
    for ranking in (text, semantic):
        for rank, chunk in enumerate(ranking, 1):
            scores[chunk] += 1 / (RRF_K + rank)
    if mode == "graph":
        _boost_neighbors(database, repository, sha, scores)
        storage.check_snapshot(database, repository, sha)
    return _rank(scores)[:storage.SEARCH_LIMIT]


def retrieve(
    database: Path, repository: str, sha: str, query: str, *, mode: SearchMode = "semantic", fallback: bool = True,
    extra: list[str] | None = None,
) -> Retrieval:
    try:
        return Retrieval(find(database, repository, sha, query, mode=mode, extra=extra), mode)
    except EmbeddingUnavailable:
        if not fallback:
            raise
        return Retrieval(find(database, repository, sha, query, mode="text", extra=extra), "text", fallback=True)
