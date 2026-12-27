import logging
import os
import re
import shutil
import subprocess
import tokenize
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path, PurePosixPath
from urllib.parse import quote

from pydantic import BaseModel, field_validator
from pydantic_core import PydanticCustomError

MAX_FILES = 1000
MAX_BYTES = 8_000_000
MAX_LINES = 50_000
GITHUB_URL = re.compile(
    r"https://github\.com/([a-z0-9]+(?:-[a-z0-9]+)*)/([a-z0-9_.-]+)/?",
    re.ASCII | re.IGNORECASE,
)
MARKDOWN_SUFFIXES = {".md", ".markdown"}
README_SUFFIXES = {"", ".rst", ".txt", ".adoc", ".org"}


class ImportFailure(Exception):
    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


class Repository(BaseModel):
    name: str

    @field_validator("name", mode="before")
    @classmethod
    def parse_url(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise PydanticCustomError("empty_repository_url", "Вставьте ссылку на репозиторий GitHub.")
        match = GITHUB_URL.fullmatch(value)
        if match:
            owner, repo = match.groups()
            if repo.lower().endswith(".git"):
                repo = repo[:-4]
            if 1 <= len(repo) <= 100 and repo not in {".", ".."} and len(owner) <= 39:
                return f"{owner.lower()}/{repo.lower()}"
        raise PydanticCustomError(
            "invalid_repository_url", "Вставьте HTTPS-ссылку вида https://github.com/owner/repo."
        )

    @property
    def url(self) -> str:
        return f"https://github.com/{self.name}"


@dataclass(frozen=True)
class SourceFile:
    path: str
    text: str


def file_url(repository: str, sha: str, path: str, lines: tuple[int, int] | None = None) -> str:
    url = f"https://github.com/{repository}/blob/{sha}/{quote(path)}"
    if lines is None:
        return url
    start, end = lines
    return f"{url}#L{start}" if start == end else f"{url}#L{start}-L{end}"


def ensure_git_on_path() -> None:
    """Git, поставленный уже после запуска программы, не виден в её PATH: ищем его в обычных папках установки Windows."""
    if os.name != "nt" or shutil.which("git"):
        return
    roots = (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"), os.environ.get("LOCALAPPDATA"))
    for root in filter(None, roots):
        for folder in (Path(root) / "Git" / "cmd", Path(root) / "Programs" / "Git" / "cmd"):
            if (folder / "git.exe").is_file():
                os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")
                return


def run_git(
    args: list[str], *, directory: Path, input_data: bytes | None = None
) -> bytes:
    ensure_git_on_path()
    env = {key: value for key, value in os.environ.items() if not key.upper().startswith("GIT_")}
    env.update(
        GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=os.devnull,
        GIT_TERMINAL_PROMPT="0",
        GIT_ASKPASS="",
        GIT_ALLOW_PROTOCOL="https",
        LC_ALL="C",
    )
    result = subprocess.run(
        ["git", *args],
        cwd=directory,
        env=env,
        input=input_data,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
        check=True,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),  # in the tray each git would open a console window
    )
    return result.stdout


def git_network_options() -> list[str]:
    options = ["-c", "credential.helper=", "-c", "http.followRedirects=false"]
    # The portable build bundles MinGit and points CODEMAP_GIT_CAINFO at its CA list; GIT_* variables are stripped above.
    bundle = os.environ.get("CODEMAP_GIT_CAINFO", "").strip()
    if bundle:
        options += ["-c", f"http.sslCAInfo={bundle}"]
    return options


def clone_repository(repository: Repository, directory: Path) -> Path:
    target = directory / "snapshot.git"
    try:
        run_git(
            [
                *git_network_options(),
                "clone", "--bare", "--depth=1", "--single-branch", "--no-tags",
                "--template=", "--", f"{repository.url}.git", str(target),
            ],
            directory=directory,
        )
    except FileNotFoundError as error:
        raise ImportFailure("Установите Git и добавьте его в PATH, затем повторите импорт.", 503) from error
    except subprocess.TimeoutExpired as error:
        raise ImportFailure("GitHub не ответил за 60 секунд. Повторите импорт.", 504) from error
    except subprocess.CalledProcessError as error:
        message = error.stderr.lower()
        if any(marker in message for marker in (b"not found", b"terminal prompts disabled", b"authentication failed")):
            raise ImportFailure("Репозиторий недоступен. Проверьте, что ссылка верна и репозиторий публичный.", 404) from error
        raise ImportFailure("Не удалось получить репозиторий с GitHub. Проверьте ссылку и подключение к сети.", 502) from error
    return target


def snapshot_sha(directory: Path) -> str:
    try:
        return run_git(["rev-parse", "--verify", "HEAD^{commit}"], directory=directory).decode("ascii").strip()
    except subprocess.CalledProcessError as error:
        raise ImportFailure("В основной ветке пока нет коммитов.", 422) from error


def supported(path: PurePosixPath) -> bool:
    suffix = path.suffix.lower()
    return (
        suffix == ".py"
        or suffix in MARKDOWN_SUFFIXES
        or path.name.lower() == "pyproject.toml"
        or (
            len(path.parts) == 1
            and path.stem.lower() == "readme"
            and suffix in README_SUFFIXES
        )
    )


def read_sources(directory: Path, sha: str) -> list[SourceFile]:
    tree = run_git(["ls-tree", "-r", "-l", "-z", sha], directory=directory)
    selected = []
    total_bytes = 0
    for record in tree.split(b"\0"):
        if not record:
            continue
        metadata, raw_path = record.split(b"\t", 1)
        mode, _, object_id, raw_size = metadata.split()
        if mode not in (b"100644", b"100755"):
            continue
        name = raw_path.decode("utf-8", "surrogateescape")
        path = PurePosixPath(name)
        if not supported(path):
            continue
        try:
            raw_path.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ImportFailure("В репозитории есть имя исходного файла вне UTF-8.", 422) from error
        size = int(raw_size)
        total_bytes += size
        selected.append((name, object_id, size))
        if len(selected) > MAX_FILES:
            raise ImportFailure(f"Слишком много файлов. Предел импорта — {MAX_FILES} файлов.", 413)
        if total_bytes > MAX_BYTES:
            limit = f"{MAX_BYTES / 1_000_000:g} МБ" if MAX_BYTES >= 1_000_000 else f"{MAX_BYTES} байт"
            raise ImportFailure(f"Слишком много текста. Предел импорта — {limit}.", 413)

    object_ids = b"".join(object_id + b"\n" for _, object_id, _ in selected)
    blobs = BytesIO(run_git(["cat-file", "--batch"], directory=directory, input_data=object_ids))
    sources = []
    total_lines = 0
    for path, object_id, size in selected:
        expected_header = b"%s blob %d\n" % (object_id, size)
        if blobs.readline() != expected_header:
            raise ImportFailure("Не удалось прочитать файлы зафиксированного коммита.", 502)
        raw = blobs.read(size)
        if len(raw) != size or blobs.read(1) != b"\n":
            raise ImportFailure("Не удалось прочитать файлы зафиксированного коммита.", 502)
        try:
            encoding = "utf-8-sig"
            if path.lower().endswith(".py"):
                encoding, _ = tokenize.detect_encoding(BytesIO(raw).readline)
            text = raw.decode(encoding)
            if "\0" in text:
                raise ValueError("null byte")
        except (ValueError, LookupError, SyntaxError):
            # One damaged file, often a test sample, must not close the whole repository.
            logging.getLogger(__name__).warning("Файл %s пропущен: его не удалось прочитать как текст.", path)
            continue
        if text:
            normalized = text.replace("\r\n", "\n").replace("\r", "\n")
            total_lines += normalized.count("\n") + (not normalized.endswith("\n"))
        if total_lines > MAX_LINES:
            raise ImportFailure(f"Слишком много текста. Предел импорта — {MAX_LINES} строк.", 413)
        sources.append(SourceFile(path, text))
    if not any(source.path.lower().endswith(".py") for source in sources):
        raise ImportFailure("В основной ветке не найдено файлов .py. Выберите Python-репозиторий.", 422)
    return sources
