"""Портативный запуск CodeMap: ключ API, данные рядом с программой, встроенный Git и браузер."""
import argparse
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

SETTINGS_NAME = "settings.env"
KEY_NAME = "CODEMAP_LLM_API_KEY"
KEY_PAGE = "https://platform.deepseek.com/api_keys"
PREFERRED_PORT = 8002
SELF_CHECK_REPOSITORY = "https://github.com/octocat/Hello-World.git"
SETTINGS_TEMPLATE = f"""# Настройки CodeMap. Файл можно править в Блокноте, после правки перезапустите программу.
# Ключ API DeepSeek (получить: {KEY_PAGE}):
{KEY_NAME}=
# Необязательно: другая модель или другой провайдер с OpenAI-совместимым API.
# CODEMAP_LLM_BASE_URL=https://api.deepseek.com
# CODEMAP_LLM_MODEL=deepseek-flash
# Какая модель отвечает: cloud (DeepSeek по ключу) или local (Ollama на этом компьютере).
# Переключать можно и в программе, кнопкой «Модель» вверху; здесь задаётся значение по умолчанию.
# CODEMAP_LLM_PROVIDER=cloud
# CODEMAP_OLLAMA_MODEL=qwen3:4b
"""


def app_dir() -> Path:
    """Папка с CodeMap.exe (или корень репозитория при запуске из исходников)."""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def parse_settings(text: str) -> dict[str, str]:
    values = {}
    for line in text.splitlines():
        line = line.strip().lstrip("﻿")
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, value = line.split("=", 1)
        values[name.strip()] = value.strip().strip("\"'")
    return values


def load_settings(path: Path) -> None:
    """Подставляет значения из файла; реальные переменные окружения важнее."""
    if not path.is_file():
        return
    for name, value in parse_settings(path.read_text(encoding="utf-8", errors="replace")).items():
        if value and not os.environ.get(name):
            os.environ[name] = value


def save_key(path: Path, key: str) -> None:
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []
    if not lines:
        lines = SETTINGS_TEMPLATE.splitlines()
    replaced = False
    for index, line in enumerate(lines):
        if line.strip().lstrip("﻿").startswith(f"{KEY_NAME}="):
            lines[index] = f"{KEY_NAME}={key}"
            replaced = True
    if not replaced:
        lines.append(f"{KEY_NAME}={key}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def mask(key: str) -> str:
    return f"{key[:3]}…{key[-4:]}" if len(key) > 10 else "***"


def check_key(key: str, base_url: str) -> bool | None:
    """True — ключ принят, False — отклонён (401), None — проверить не удалось."""
    request = Request(base_url.rstrip("/") + "/models", headers={"Authorization": f"Bearer {key}"})
    try:
        with urlopen(request, timeout=15):
            return True
    except HTTPError as error:
        return False if error.code == 401 else None
    except (OSError, URLError, ValueError):
        return None


def interactive() -> bool:
    """Есть ли живой терминал. На Windows NUL (stdin=DEVNULL) тоже выглядит как терминал, поэтому ввод ещё и защищён."""
    try:
        return bool(sys.stdin) and sys.stdin.isatty()
    except (ValueError, OSError):
        return False


def prompt_for_key(path: Path) -> bool:
    """Просит ключ у пользователя и сохраняет его. False — пользователь пропустил ввод."""
    base_url = os.environ.get("CODEMAP_LLM_BASE_URL", "").strip() or "https://api.deepseek.com"
    print("\nДля ответов на вопросы и ИИ-карты нужен ключ API DeepSeek.")
    print(f"Получить его можно здесь: {KEY_PAGE}")
    print("Ввод ключа можно пропустить (Enter): импорт, поиск по словам и граф импортов работают и без него.")
    for _ in range(3):
        try:
            key = input("\nВставьте ключ API и нажмите Enter: ").strip().strip("\"'")
        except (EOFError, KeyboardInterrupt):
            print()
            return False
        if not key:
            return False
        verdict = check_key(key, base_url)
        if verdict is False:
            print("Ключ не принят сервисом. Проверьте, что скопировали его целиком.")
            continue
        if verdict is None:
            print("Не удалось проверить ключ (нет связи с сервисом). Сохраняю как есть.")
        save_key(path, key)
        os.environ[KEY_NAME] = key
        print(f"Ключ {mask(key)} сохранён в {path.name}.")
        return True
    print("Ключ не введён. Его можно добавить позже в файл settings.env.")
    return False


def use_bundled_git(root: Path) -> None:
    """Если рядом лежит MinGit (папка git), подключает его и его список сертификатов."""
    git_root = root / "git"
    if not (git_root / "cmd" / "git.exe").is_file():
        return
    os.environ["PATH"] = str(git_root / "cmd") + os.pathsep + os.environ.get("PATH", "")
    bundle = git_root / "mingw64" / "etc" / "ssl" / "certs" / "ca-bundle.crt"
    if bundle.is_file():
        os.environ.setdefault("CODEMAP_GIT_CAINFO", str(bundle))


def git_works() -> bool:
    """Git должен не только существовать: на macOS без Command Line Tools /usr/bin/git лишь предлагает установку."""
    try:
        return subprocess.run(["git", "--version"], capture_output=True, timeout=20).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def git_help() -> str:
    if sys.platform == "darwin":
        return "Установите Git: выполните в Терминале команду xcode-select --install и перезапустите программу."
    if sys.platform.startswith("linux"):
        return "Установите Git: sudo apt install git (Debian/Ubuntu) или sudo dnf install git (Fedora)."
    return "Установите Git с https://git-scm.com/download/win или положите папку git рядом с программой."


def free_port(preferred: int = PREFERRED_PORT) -> int:
    for port in (preferred, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind(("127.0.0.1", port))
            except OSError:
                continue
            return probe.getsockname()[1]
    raise OSError("Не нашлось свободного порта.")


def open_browser_when_ready(url: str, port: int) -> None:
    def wait_and_open() -> None:
        for _ in range(100):
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                    break
            except OSError:
                time.sleep(0.2)
        else:
            return
        webbrowser.open(url)

    threading.Thread(target=wait_and_open, daemon=True).start()


def self_check(root: Path) -> int:
    """Проверка сборки без запуска сервера: ресурсы, запись данных, Git и сеть. Нужна для CI."""
    from codemap import app as app_module, repository

    results = []

    def step(name: str, action) -> None:
        try:
            detail = action()
            results.append(True)
            print(f"[OK]   {name}" + (f": {detail}" if detail else ""))
        except Exception as error:  # noqa: BLE001 - the check reports every failure and moves on
            results.append(False)
            print(f"[FAIL] {name}: {error}")

    def resources() -> None:
        for relative in ("static/workspace.mjs", "static/style.css", "templates/index.html"):
            if not (app_module.PACKAGE / relative).is_file():
                raise FileNotFoundError(relative)

    def data_dir() -> str:
        data = root / "data"
        data.mkdir(exist_ok=True)
        probe = data / ".write-test"
        probe.write_text("ok")
        probe.unlink()
        return str(data)

    def git_version() -> str:
        output = subprocess.run(["git", "--version"], capture_output=True, text=True, timeout=30, check=True)
        return output.stdout.strip()

    def clone() -> str:
        with TemporaryDirectory(prefix="codemap-check-") as temporary:
            checkout = repository.clone_repository(
                repository.Repository(name=SELF_CHECK_REPOSITORY), Path(temporary),
            )
            return repository.snapshot_sha(checkout)[:12]

    step("Статика и шаблоны", resources)
    step("Папка данных доступна для записи", data_dir)
    step("Git найден", git_version)
    step("Клонирование с GitHub", clone)
    return 0 if all(results) else 1


class ConnectionResetFilter(logging.Filter):
    """Браузер закрыл соединение (перезагрузка, закрытая вкладка): Windows пишет это в консоль как ошибку, хотя всё работает."""

    def filter(self, record: logging.LogRecord) -> bool:
        error = record.exc_info[1] if record.exc_info else None
        return not isinstance(error, (ConnectionResetError, ConnectionAbortedError))


def quiet_connection_resets() -> None:
    logging.getLogger("asyncio").addFilter(ConnectionResetFilter())


def tray_wanted(arguments: argparse.Namespace) -> bool:
    """Собранная Windows-версия без консоли (CodeMap.exe) живёт в трее; CodeMap-console.exe и запуск из исходников нет."""
    if arguments.no_tray or arguments.self_check:
        return False
    if arguments.tray:
        return True
    frozen = getattr(sys, "frozen", False)
    return bool(frozen and sys.platform == "win32" and "console" not in Path(sys.executable).stem.lower())


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(prog="CodeMap", description="CodeMap — изучение Python-репозиториев GitHub")
    parser.add_argument("--set-key", action="store_true", help="ввести ключ API заново")
    parser.add_argument("--no-browser", action="store_true", help="не открывать браузер автоматически")
    parser.add_argument(
        "--port", type=int, default=PREFERRED_PORT, help=f"предпочтительный порт (по умолчанию {PREFERRED_PORT})",
    )
    parser.add_argument("--tray", action="store_true", help="работать значком в трее, без окна консоли")
    parser.add_argument("--no-tray", action="store_true", help="не использовать трей (обычный запуск в консоли)")
    parser.add_argument("--self-check", action="store_true", help="проверить сборку и выйти")
    arguments = parser.parse_args(argv)

    root = app_dir()
    settings = root / SETTINGS_NAME
    os.environ["CODEMAP_PORTABLE"] = "1"
    use_bundled_git(root)
    from codemap.repository import ensure_git_on_path

    ensure_git_on_path()  # Git installed after the PATH of this window was made is still found
    if arguments.self_check:
        return self_check(root)

    if not settings.is_file():
        settings.write_text(SETTINGS_TEMPLATE, encoding="utf-8")
    load_settings(settings)
    tray = tray_wanted(arguments)
    if tray:
        from codemap import tray as tray_module

        # A second launch only opens the page of the program that is already running.
        existing = tray_module.running_url(root / "data")
        if existing:
            if not arguments.no_browser:
                webbrowser.open(existing)
            return 0
        tray_module.redirect_output(root / "data" / tray_module.LOG_NAME)
    if (arguments.set_key or not os.environ.get(KEY_NAME)) and interactive() and not tray:
        prompt_for_key(settings)
    if not os.environ.get(KEY_NAME):
        print(
            f"\nКлюч API не задан: будет использоваться локальная модель (Ollama), если она запущена. "
            f"Для облачной модели добавьте ключ в {settings} и перезапустите."
        )
    if not git_works():
        print(f"\nGit не найден или не работает: импорт репозиториев не заработает. {git_help()}")

    import uvicorn

    from codemap.app import create_app

    quiet_connection_resets()

    port = free_port(arguments.port)
    url = f"http://127.0.0.1:{port}/"
    application = create_app(root / "data" / "codemap.sqlite3")
    if tray:
        from codemap import qa

        quiet_connection_resets()
        return tray_module.run(
            application, port=port, root=root, open_browser=not arguments.no_browser,
            provider_title=lambda: "облачная" if qa.provider() == "cloud" else "локальная",
        )
    print(f"\nCodeMap запущен: {url}\nЧтобы остановить, закройте это окно или нажмите Ctrl+C.\n", flush=True)
    if not arguments.no_browser:
        open_browser_when_ready(url, port)
    uvicorn.run(application, host="127.0.0.1", port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
