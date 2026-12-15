"""Все тесты Python, по процессу на файл: `python tests/run_parallel.py`.

Проверяет то же, что `python -m unittest discover -s tests`, но быстрее: файлы идут одновременно.
"""
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

TESTS = Path(__file__).resolve().parent


def run(module: str) -> tuple[str, int, str]:
    paths = [str(TESTS), os.environ.get("PYTHONPATH", "")]
    result = subprocess.run(
        [sys.executable, "-m", "unittest", module], cwd=TESTS.parent, capture_output=True,
        env={**os.environ, "PYTHONPATH": os.pathsep.join(filter(None, paths)), "PYTHONIOENCODING": "utf-8"},
    )
    return module, result.returncode, result.stderr.decode("utf-8", "replace")


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    start = time.time()
    modules = sorted(path.stem for path in TESTS.glob("test*.py"))
    with ThreadPoolExecutor(os.cpu_count() or 4) as pool:
        results = list(pool.map(run, modules))

    total = skipped = 0
    failed = []
    for module, code, output in results:
        ran = re.search(r"^Ran (\d+) tests?", output, re.M)
        skips = re.search(r"skipped=(\d+)", output)
        total += int(ran[1]) if ran else 0
        skipped += int(skips[1]) if skips else 0
        if code:
            failed.append(module)
            print(f"===== {module} =====\n{output}")

    verdict = f"FAILED: {', '.join(failed)}" if failed else "OK"
    print(f"Ran {total} tests in {time.time() - start:.1f}s, skipped {skipped}. {verdict}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
