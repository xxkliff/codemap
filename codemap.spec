# PyInstaller: портативная сборка CodeMap в одну папку (CodeMap.exe + библиотеки).
# Сборка: pyinstaller codemap.spec --noconfirm --clean
import sys

from PyInstaller.utils.hooks import collect_submodules

hidden_imports = collect_submodules("uvicorn") + ["multipart", "python_multipart"]
# Значок в трее: на каждой ОС свой бэкенд pystray.
hidden_imports += collect_submodules("pystray")

analysis = Analysis(
    ["run_codemap.py"],
    pathex=["."],
    datas=[
        ("codemap/static", "codemap/static"),
        ("codemap/templates", "codemap/templates"),
    ],
    hiddenimports=hidden_imports,
    excludes=["tkinter"],
)
archive = PYZ(analysis.pure)
# CodeMap.exe: без окна консоли, живёт значком в трее (Windows). Остальные ОС получают тот же файл с консолью.
executable = EXE(
    archive,
    analysis.scripts,
    [],
    exclude_binaries=True,
    name="CodeMap",
    console=sys.platform != "win32",
    icon="packaging/codemap.ico",
    upx=False,
)
# CodeMap-console.exe: то же приложение с чёрным окном, для диагностики и проверок в CI (только Windows).
console_executable = EXE(
    archive,
    analysis.scripts,
    [],
    exclude_binaries=True,
    name="CodeMap-console",
    console=True,
    icon="packaging/codemap.ico",
    upx=False,
)
collected = COLLECT(
    executable,
    *([console_executable] if sys.platform == "win32" else []),
    analysis.binaries,
    analysis.datas,
    name="CodeMap",
    upx=False,
)
