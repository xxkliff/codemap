"""Ответы по платной подписке через официальные программы Claude Code и Codex CLI.

Токены входа CodeMap не читает и не хранит: вход, его обновление и лимиты остаются за самими программами.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
from contextlib import suppress
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory

TITLES = {"claude": "Claude", "codex": "ChatGPT"}
PROGRAMS = {"claude": "Claude Code", "codex": "Codex CLI"}
INSTALL = {"claude": "https://code.claude.com/docs/en/setup", "codex": "https://learn.chatgpt.com/docs/codex/cli"}
# Редакторы ставят те же программы внутрь своих расширений, мимо PATH.
EXTENSIONS = {
    "claude": "anthropic.claude-code-*/resources/native-binary/claude",
    "codex": "openai.chatgpt-*/bin/*/codex",
}
# В запросе лежит чужой код, поэтому модель остаётся без инструментов: без файлов, команд, сети и подключённых
# приложений. У Codex без --disable apps модели доступна, например, почта из аккаунта ChatGPT.
ASK = {
    "claude": [
        "-p", "--output-format", "json", "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
        "--system-prompt", "Выполни инструкцию и верни только json-объект.",
    ],
    "codex": [
        "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
        "--sandbox", "read-only", "--color", "never", "-c", "web_search=disabled",
        *(part for feature in (
            "shell_tool", "unified_exec", "apps", "plugins", "multi_agent", "image_generation", "browser_use",
            "computer_use", "view_image",
        ) for part in ("--disable", feature)),
        "-",
    ],
}
STATUS = {"claude": ["auth", "status"], "codex": ["login", "status"]}
LOGIN = {"claude": ["auth", "login", "--claudeai"], "codex": ["login"]}
# С ключом в окружении программа списывала бы деньги с API, а не лимит подписки.
API_KEYS = {"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"}
WINDOWS = sys.platform == "win32"
EFFORTS = ("low", "medium", "high", "xhigh", "max")
CLAUDE_MODELS = [
    {"id": "claude-sonnet-5-5", "title": "Sonnet 5.5", "efforts": list(EFFORTS), "effort": "high"},
    {"id": "claude-opus-5-5", "title": "Opus 5.5", "efforts": list(EFFORTS), "effort": "medium"},
]

_logins: dict[str, subprocess.Popen] = {}
_login_lock = threading.Lock()
_chosen: dict[str, tuple[str, str]] = {}


class SubscriptionError(Exception):
    """Причина, понятная пользователю."""


def find(name: str) -> str | None:
    if found := shutil.which(name):
        return found
    suffix = ".exe" if WINDOWS else ""
    candidates = [Path.home() / ".local" / "bin" / (name + suffix)]
    extensions = (Path.home() / ".vscode" / "extensions").glob(EXTENSIONS[name] + suffix)
    candidates += sorted(extensions, key=lambda path: path.stat().st_mtime, reverse=True)
    return next((str(path) for path in candidates if path.is_file()), None)


def models(name: str) -> list[dict]:
    """Модели на выбор, у каждой её уровни effort. Для Codex это список, который он сам получил для аккаунта."""
    if name == "claude":
        return CLAUDE_MODELS
    path = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "models_cache.json"
    try:
        return codex_models(path, path.stat().st_mtime_ns)
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return []  # Codex still answers with its own default model


@lru_cache(maxsize=1)
def codex_models(path: Path, _changed: int) -> list[dict]:
    found = []
    for model in json.loads(path.read_text(encoding="utf-8"))["models"]:
        efforts = [level["effort"] for level in model["supported_reasoning_levels"] if level["effort"] in EFFORTS]
        if model["visibility"] == "list" and efforts:
            default = model.get("default_reasoning_level")
            found.append({
                "id": model["slug"], "title": model["display_name"], "efforts": efforts,
                "effort": default if default in efforts else efforts[0],
            })
    return found


def choose(name: str, model: str, effort: str) -> None:
    """Запоминает выбор. Если его больше нет в списке, отвечает первая модель, см. selected."""
    _chosen[name] = (model, effort)


def selected(name: str) -> tuple[dict, str] | None:
    available = models(name)
    if not available:
        return None
    wanted, effort = _chosen.get(name, ("", ""))
    model = next((item for item in available if item["id"] == wanted), available[0])
    return model, effort if effort in model["efforts"] else model["effort"]


def effort_for(name: str, light: bool) -> str:
    """Выбранный effort; для лёгкого запроса low, если модель его умеет. Пустая строка: уровень решает сама программа."""
    choice = selected(name)
    if choice is None:
        return ""
    return "low" if light and "low" in choice[0]["efforts"] else choice[1]


def command(name: str, light: bool = False) -> list[str]:
    choice = selected(name)
    if choice is None:
        return ASK[name]
    model, effort = choice[0], effort_for(name, light)
    level = ["--effort", effort] if name == "claude" else ["-c", f"model_reasoning_effort={effort}"]
    return [ASK[name][0], "--model", model["id"], *level, *ASK[name][1:]]


def start(program: str, arguments: list[str], **streams) -> subprocess.Popen:
    return subprocess.Popen(
        [program, *arguments], env={key: value for key, value in os.environ.items() if key not in API_KEYS},
        start_new_session=not WINDOWS, creationflags=subprocess.CREATE_NO_WINDOW if WINDOWS else 0, **streams,
    )


def stop(process: subprocess.Popen) -> None:
    """Останавливает программу вместе с дочерними: версия из npm запускает настоящую программу отдельным процессом."""
    if process.poll() is not None:
        return
    if WINDOWS:
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(process.pid)],
            capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW,
        )
    else:
        with suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def run(program: str, arguments: list[str], *, text: str = "", timeout: int) -> tuple[int, str, str]:
    # Пустая папка: программа не должна подхватить настройки и файлы того места, откуда запущен CodeMap.
    with TemporaryDirectory(prefix="codemap-llm-", ignore_cleanup_errors=True) as folder:
        process = start(
            program, arguments, cwd=folder, encoding="utf-8", errors="replace",
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        )
        try:
            output, errors = process.communicate(text, timeout=timeout)
        finally:
            stop(process)
        return process.returncode, output, errors


def signed_in(name: str, program: str) -> bool:
    """Вход именно по подписке: вход по ключу API или через Console оплачивается отдельно."""
    try:
        code, output, errors = run(program, STATUS[name], timeout=15)
        if name == "codex":
            return code == 0 and "ChatGPT" in output + errors
        return code == 0 and json.loads(output).get("authMethod") == "claude.ai"
    except (OSError, subprocess.SubprocessError, ValueError, AttributeError):
        return False


def status(name: str) -> dict:
    program = find(name)
    login = _logins.get(name)
    choice = selected(name)
    if program is None:
        state, detail = "missing", f"Установите {PROGRAMS[name]}, статус обновится сам."
    elif signed_in(name, program):
        effort = f"Effort {choice[1]}." if choice else ""
        state, detail = "ready", f"{effort}\nРасходуется лимит подписки."
    elif login is not None and login.poll() is None:
        state, detail = "signing_in", "Завершите вход в открывшемся окне браузера."
    else:
        state, detail = "signed_out", f"Войдите в аккаунт {TITLES[name]} с подпиской."
    return {
        "id": name, "title": TITLES[name], "kind": "subscription", "state": state,
        "model": choice[0]["title"] if choice and state == "ready" else PROGRAMS[name],
        "options": {"models": models(name), "model": choice[0]["id"], "effort": choice[1]} if choice else None,
        "ready": state == "ready", "detail": detail, "install_url": INSTALL[name],
    }


def login(name: str) -> None:
    """Запускает вход самой программы: она открывает страницу входа в браузере и сама сохраняет результат."""
    program = find(name)
    if program is None:
        raise SubscriptionError(f"{PROGRAMS[name]} не установлена на этом компьютере.")
    with _login_lock:
        if name in _logins:
            stop(_logins.pop(name))
        try:
            _logins[name] = start(
                program, LOGIN[name], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except OSError as error:
            raise SubscriptionError(f"Не удалось запустить {PROGRAMS[name]}.") from error


def close() -> None:
    with _login_lock:
        while _logins:
            stop(_logins.popitem()[1])


def claude_result(output: str) -> tuple[str, dict[str, int]]:
    """Текст ответа и расход из JSON, в котором отвечает Claude Code. Другой вывод возвращается как есть."""
    try:
        data = json.loads(output)
        text = str(data["result"])
    except (ValueError, KeyError, TypeError):
        return output, {}
    try:
        usage = data["usage"]
        cached = usage["cache_read_input_tokens"]
        return text, {
            "input_tokens": usage["input_tokens"] + usage["cache_creation_input_tokens"] + cached,
            "cached_tokens": cached, "output_tokens": usage["output_tokens"],
        }
    except (KeyError, TypeError):
        return text, {}  # the answer matters more than its cost


def ask(name: str, text: str, timeout: int, light: bool = False) -> tuple[str, dict[str, int]]:
    """Ответ и расход токенов. Codex не сообщает расход в обычном выводе, для него он пустой."""
    program = find(name)
    if program is None:
        raise SubscriptionError(f"{PROGRAMS[name]} не установлена на этом компьютере.")
    try:
        code, output, errors = run(program, command(name, light), text=text, timeout=timeout)
    except subprocess.TimeoutExpired as error:
        raise SubscriptionError(f"{TITLES[name]} не ответил за {timeout} с. Повторите запрос.") from error
    except OSError as error:
        raise SubscriptionError(f"Не удалось запустить {PROGRAMS[name]}.") from error
    usage: dict[str, int] = {}
    if name == "claude":
        output, usage = claude_result(output)
    if code:
        lines = (output.strip() or errors.strip()).splitlines()
        reason = lines[-1][:300] if lines else f"код {code}"
        raise SubscriptionError(f"{TITLES[name]} не ответил: {reason}. Проверьте вход и лимит в меню «Модель».")
    return output, usage
