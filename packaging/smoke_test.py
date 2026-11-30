"""Смоук-тест собранной программы на любой ОС: запускает её, ждёт ответа сервера, проверяет статику.

Использование: python packaging/smoke_test.py путь/к/CodeMap[.exe]
"""
import socket
import subprocess
import sys
import time
import urllib.request


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def fetch(url: str) -> tuple[int, str]:
    with urllib.request.urlopen(url, timeout=3) as response:
        return response.status, response.read().decode("utf-8", "replace")


def main(executable: str) -> int:
    # CI consoles on Windows use cp1252; without this a Cyrillic message would hide the real failure.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    port = free_port()
    process = subprocess.Popen(
        [executable, "--no-browser", "--port", str(port)],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    failure = None
    try:
        deadline = time.monotonic() + 90
        while True:
            if process.poll() is not None:
                failure = f"программа завершилась с кодом {process.returncode}"
                break
            try:
                status, body = fetch(base + "/")
                if status == 200 and "CodeMap" in body:
                    break
            except OSError:
                pass
            if time.monotonic() > deadline:
                failure = "сервер не ответил за 90 секунд"
                break
            time.sleep(0.5)
        if failure is None:
            for path in ("/static/style.css", "/static/workspace.mjs"):
                status, _ = fetch(base + path)
                if status != 200:
                    failure = f"{path} вернул {status}"
                    break
    finally:
        process.terminate()
        try:
            process.wait(10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    if failure:
        print(f"[FAIL] {failure}")
        print("--- вывод программы ---")
        print((process.stdout.read() or b"").decode("utf-8", "replace"))
        return 1
    print(f"[OK]   сервер отвечает на порту {port}, статика отдаётся")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1]))
