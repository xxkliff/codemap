"""CodeMap как приложение в области уведомлений (трее): без чёрного окна, с иконкой и меню.

Сервер работает в фоновом потоке, а в главном потоке крутится иконка. Если трей создать не удалось,
программа не падает: сервер продолжает работать, а адрес можно открыть из журнала.
"""
import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path
from urllib.request import urlopen

from codemap.launcher import site_url

PORT_FILE = "port.txt"
LOG_NAME = "codemap.log"
LOG_LIMIT = 1_000_000
INK = (31, 107, 82)
PAPER = (247, 249, 246)


def draw_icon(size: int = 64):
    """Иконка: зелёный квадрат и маленький граф из трёх файлов, связанных стрелками-линиями."""
    from PIL import Image, ImageDraw

    scale = 4
    big = size * scale
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    canvas = ImageDraw.Draw(image)
    canvas.rounded_rectangle((0, 0, big - 1, big - 1), radius=big // 5, fill=INK)
    points = [(.30, .30), (.72, .38), (.46, .74)]
    pixels = [(x * big, y * big) for x, y in points]
    width = max(2, big // 24)
    for start, end in ((0, 1), (0, 2), (1, 2)):
        canvas.line((*pixels[start], *pixels[end]), fill=PAPER, width=width)
    radius = big // 9
    for x, y in pixels:
        canvas.rounded_rectangle((x - radius, y - radius, x + radius, y + radius), radius=radius // 3, fill=PAPER)
    return image.resize((size, size), Image.LANCZOS)


def save_icon_file(path: Path) -> None:
    """Файл .ico для самого CodeMap.exe (значок в проводнике и на панели задач)."""
    sizes = (16, 24, 32, 48, 64, 128, 256)
    draw_icon(256).save(path, format="ICO", sizes=[(item, item) for item in sizes])


def running_url(data_dir: Path) -> str | None:
    """Адрес уже запущенного CodeMap, чтобы второй запуск открыл его, а не создавал второй сервер."""
    try:
        port = int((data_dir / PORT_FILE).read_text(encoding="utf-8").strip())
        # The program itself asks by number: only browsers are sure to know the name.
        with urlopen(f"http://127.0.0.1:{port}/", timeout=1.5) as response:
            return site_url(port) if "CodeMap" in response.read(200_000).decode("utf-8", "replace") else None
    except (OSError, ValueError):
        return None


def redirect_output(log_path: Path) -> None:
    """Без консоли у программы нет stdout/stderr, а uvicorn и print без них падают: пишем всё в журнал."""
    log_path.parent.mkdir(parents=True, exist_ok=True)
    mode = "w" if log_path.exists() and log_path.stat().st_size > LOG_LIMIT else "a"
    stream = open(log_path, mode, encoding="utf-8", errors="replace", buffering=1)  # noqa: SIM115 - lives as long as the program
    sys.stdout = stream
    sys.stderr = stream


def open_path(path: Path) -> None:
    if sys.platform == "win32":
        os.startfile(path)  # noqa: S606 - the path is ours, the system picks the program
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)])


def wait_for_port(port: int, seconds: float = 60) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        with socket.socket() as probe:
            probe.settimeout(.5)
            if probe.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(.25)
    return False


def build_menu(pystray, *, url: str, root: Path, log_path: Path, quit_app, provider_title):
    def open_app(*_):
        webbrowser.open(url)

    def folder(path: Path):
        return lambda *_: open_path(path)

    return pystray.Menu(
        pystray.MenuItem("Открыть CodeMap", open_app, default=True),
        pystray.MenuItem(lambda _item: f"Модель: {provider_title()}", None, enabled=False),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Настройки (ключ и модель)", folder(root / "settings.env")),
        pystray.MenuItem("Папка с данными", folder(root / "data")),
        pystray.MenuItem("Журнал работы", folder(log_path)),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Выход", quit_app),
    )


def run(application, *, port: int, root: Path, first_page: str | None = None, provider_title=lambda: "") -> int:
    import uvicorn

    data_dir = root / "data"
    log_path = data_dir / LOG_NAME
    url = site_url(port)
    server = uvicorn.Server(uvicorn.Config(application, host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, name="codemap-server", daemon=True)
    thread.start()

    def announce() -> None:
        if not wait_for_port(port):
            print("Сервер не запустился за 60 секунд.", flush=True)
            return
        data_dir.mkdir(parents=True, exist_ok=True)
        (data_dir / PORT_FILE).write_text(str(port), encoding="utf-8")
        print(f"CodeMap запущен: {url}", flush=True)
        if first_page:
            webbrowser.open(first_page)

    threading.Thread(target=announce, name="codemap-announce", daemon=True).start()

    def stop() -> None:
        server.should_exit = True
        thread.join(10)
        try:
            (data_dir / PORT_FILE).unlink()
        except OSError:
            pass

    try:
        import pystray

        def quit_app(icon, *_):
            icon.visible = False
            icon.stop()

        icon = pystray.Icon(
            "CodeMap", draw_icon(64), "CodeMap",
            build_menu(pystray, url=url, root=root, log_path=log_path, quit_app=quit_app, provider_title=provider_title),
        )

        def welcome(icon):
            icon.visible = True
            try:
                icon.notify("Работает в фоне. Нажмите на значок, чтобы открыть.", "CodeMap")
            except Exception:  # noqa: BLE001 - notifications are a courtesy, not a requirement
                pass

        icon.run(setup=welcome)
    except Exception as error:  # noqa: BLE001 - without a tray the server still has to keep working
        print(f"Трей недоступен ({error}). CodeMap работает без значка: {url}", flush=True)
        try:
            while thread.is_alive():
                thread.join(1)
        except KeyboardInterrupt:
            pass
    finally:
        stop()
    return 0
