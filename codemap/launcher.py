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
from importlib.util import find_spec
from pathlib import Path
from tempfile import TemporaryDirectory

SETTINGS_NAME = "settings.env"
KEY_NAME = "CODEMAP_LLM_API_KEY"
# Browsers open *.localhost on this computer by themselves; Safari may not, so macOS keeps the number.
SITE_HOST = "127.0.0.1" if sys.platform == "darwin" else "codemap.localhost"
PREFERRED_PORTS = (80, 8002)  # with port 80 the address has no number at the end
START_PAGE = "?start=1"  # a launch opens the start page, not the repository that was open last
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # Windows only: without it git opens a console window
SELF_CHECK_REPOSITORY = "https://github.com/octocat/Hello-World.git"
SETTINGS_TEMPLATE = f"""# Настройки CodeMap. Файл можно править в Блокноте, после правки перезапустите программу.
# Облачная модель: любой сервис с OpenAI-совместимым API. Ключ, адрес и модель проще заполнить на сайте.
{KEY_NAME}=
# CODEMAP_LLM_BASE_URL=https://адрес-сервиса/v1
# CODEMAP_LLM_MODEL=имя-модели
# Какая модель отвечает: cloud (сервис по ключу), local (Ollama на этом компьютере),
# claude или codex (ваша подписка Claude или ChatGPT, ключ не нужен).
# Переключать можно и в программе, кнопкой «Модель» вверху; здесь задаётся значение по умолчанию.
# CODEMAP_LLM_PROVIDER=cloud
# CODEMAP_OLLAMA_MODEL=имя-модели-в-Ollama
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


def save_settings(path: Path, values: dict[str, str]) -> None:
    """Меняет в файле только названные настройки; остальные строки и пояснения остаются."""
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []
    if not lines:
        lines = SETTINGS_TEMPLATE.splitlines()
    for name, value in values.items():
        found = [index for index, line in enumerate(lines) if line.strip().lstrip("\ufeff").startswith(f"{name}=")]
        for index in found:
            lines[index] = f"{name}={value}"
        if not found:
            lines.append(f"{name}={value}")
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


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
        return subprocess.run(
            ["git", "--version"], capture_output=True, timeout=20, creationflags=NO_WINDOW,
        ).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def git_help() -> str:
    if sys.platform == "darwin":
        return "Установите Git: выполните в Терминале команду xcode-select --install и перезапустите программу."
    if sys.platform.startswith("linux"):
        return "Установите Git: sudo apt install git (Debian/Ubuntu) или sudo dnf install git (Fedora)."
    return "Установите Git с https://git-scm.com/download/win или положите папку git рядом с программой."


def site_url(port: int) -> str:
    return f"http://{SITE_HOST}/" if port == 80 else f"http://{SITE_HOST}:{port}/"


def answers(port: int) -> bool:
    """Windows даёт занять порт поверх чужого сервера на 0.0.0.0, поэтому одной пробы bind мало."""
    with socket.socket() as probe:
        probe.settimeout(.3)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def free_port(*preferred: int) -> int:
    for port in (*preferred, 0):
        if port and answers(port):
            continue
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
        output = subprocess.run(
            ["git", "--version"], capture_output=True, text=True, timeout=30, check=True, creationflags=NO_WINDOW,
        )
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
    """На Windows CodeMap живёт в трее; с консолью работают CodeMap-console.exe, --no-tray и запуск без pystray."""
    if arguments.no_tray or arguments.self_check:
        return False
    if arguments.tray:
        return True
    if sys.platform != "win32":
        return False
    if getattr(sys, "frozen", False):
        return "console" not in Path(sys.executable).stem.lower()
    # Without an icon a program with no window could not be closed.
    return bool(find_spec("pystray") and find_spec("PIL"))


def leave_console(root: Path, argv: list[str]) -> bool:
    """Запуск из исходников через python.exe: передаёт работу pythonw.exe, у которого нет окна, и освобождает терминал."""
    windowless = Path(sys.executable).with_name("pythonw.exe")
    if sys.platform != "win32" or getattr(sys, "frozen", False) or Path(sys.executable).stem.lower() == "pythonw" \
            or not windowless.is_file():
        return False
    subprocess.Popen(
        [str(windowless), str(root / "run_codemap.py"), *argv], cwd=root, close_fds=True,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP,
    )
    return True


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(prog="CodeMap", description="CodeMap — изучение Python-репозиториев GitHub")
    parser.add_argument("--no-browser", action="store_true", help="не открывать браузер автоматически")
    parser.add_argument(
        "--port", type=int, help=f"предпочтительный порт (по умолчанию {PREFERRED_PORTS[0]}, если занят — {PREFERRED_PORTS[1]})",
    )
    parser.add_argument("--tray", action="store_true", help="работать значком в трее, без окна консоли")
    parser.add_argument("--no-tray", action="store_true", help="не использовать трей (обычный запуск в консоли)")
    parser.add_argument("--self-check", action="store_true", help="проверить сборку и выйти")
    arguments = parser.parse_args(argv)

    root = app_dir()
    tray = tray_wanted(arguments)
    if tray and leave_console(root, sys.argv[1:] if argv is None else argv):
        print("CodeMap работает значком возле часов, терминал можно закрыть. Журнал: data/codemap.log")
        return 0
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
    if tray:
        from codemap import tray as tray_module

        # A second launch only opens the page of the program that is already running.
        existing = tray_module.running_url(root / "data")
        if existing:
            if not arguments.no_browser:
                webbrowser.open(existing + START_PAGE)
            return 0
        tray_module.redirect_output(root / "data" / tray_module.LOG_NAME)
    if not git_works():
        print(f"\nGit не найден или не работает: импорт репозиториев не заработает. {git_help()}")

    import uvicorn

    from codemap.app import create_app

    quiet_connection_resets()

    port = free_port(*(PREFERRED_PORTS if arguments.port is None else (arguments.port,)))
    url = site_url(port)
    application = create_app(root / "data" / "codemap.sqlite3")
    if tray:
        from codemap import qa

        quiet_connection_resets()
        return tray_module.run(
            application, port=port, root=root, first_page=None if arguments.no_browser else url + START_PAGE,
            provider_title=qa.provider_title,
        )
    print(f"\nCodeMap запущен: {url}\nЧтобы остановить, закройте это окно или нажмите Ctrl+C.\n", flush=True)
    if not arguments.no_browser:
        open_browser_when_ready(url + START_PAGE, port)
    uvicorn.run(application, host="127.0.0.1", port=port, log_level="warning")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
