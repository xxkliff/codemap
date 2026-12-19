import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

os.environ.setdefault("PYSTRAY_BACKEND", "dummy")

try:
    import pystray  # noqa: F401
    from PIL import Image  # noqa: F401
except Exception:  # pragma: no cover - the tray is optional
    pystray = None

from argparse import Namespace

from codemap import launcher, repository, tray


def arguments(**values):
    return Namespace(**{"tray": False, "no_tray": False, "self_check": False, **values})


@unittest.skipIf(pystray is None, "pystray и Pillow не установлены")
class TrayPartsTest(unittest.TestCase):
    def test_icon_has_the_requested_size_and_is_not_blank(self):
        image = tray.draw_icon(64)
        self.assertEqual(image.size, (64, 64))
        self.assertGreater(len(image.getcolors(maxcolors=100_000)), 3)

    def test_icon_file_contains_the_sizes_windows_asks_for(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "codemap.ico"
            tray.save_icon_file(path)
            with Image.open(path) as icon:
                self.assertIn((256, 256), icon.ico.sizes())
                self.assertIn((16, 16), icon.ico.sizes())

    def test_menu_offers_open_settings_data_log_and_exit(self):
        import pystray as module

        menu = tray.build_menu(
            module, url="http://127.0.0.1:1/", root=Path("."), log_path=Path("codemap.log"),
            quit_app=lambda *_: None, provider_title=lambda: "локальная",
        )
        titles = [item.text for item in menu.items if not item.text == "- - - -"]
        self.assertEqual(titles[0], "Открыть CodeMap")
        self.assertTrue(menu.items[0].default)
        self.assertIn("Модель: локальная", titles)
        self.assertIn("Выход", titles)
        self.assertEqual(sum("Журнал" in title or "Папка" in title or "Настройки" in title for title in titles), 3)


class SecondLaunchTest(unittest.TestCase):
    def serve(self, body):
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                self.send_response(200)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server.server_address[1]

    def test_running_codemap_is_found_by_the_port_file(self):
        port = self.serve(b"<title>CodeMap</title>")
        with TemporaryDirectory() as folder:
            (Path(folder) / tray.PORT_FILE).write_text(str(port))
            self.assertEqual(tray.running_url(Path(folder)), f"http://127.0.0.1:{port}/")

    def test_stale_or_foreign_ports_are_ignored(self):
        port = self.serve(b"some other site")
        with TemporaryDirectory() as folder:
            self.assertIsNone(tray.running_url(Path(folder)))
            (Path(folder) / tray.PORT_FILE).write_text(str(port))
            self.assertIsNone(tray.running_url(Path(folder)))
            (Path(folder) / tray.PORT_FILE).write_text("not a port")
            self.assertIsNone(tray.running_url(Path(folder)))

    def test_output_goes_to_the_log_when_there_is_no_console(self):
        with TemporaryDirectory() as folder, patch.object(sys, "stdout", None), patch.object(sys, "stderr", None):
            log = Path(folder) / "data" / "codemap.log"
            tray.redirect_output(log)
            print("привет из трея")
            sys.stdout.close()
            self.assertIn("привет из трея", log.read_text(encoding="utf-8"))


class WhenToUseTheTrayTest(unittest.TestCase):
    def test_source_run_on_windows_uses_it_when_the_icon_can_be_shown(self):
        for platform, package, expected in (("win32", object(), True), ("win32", None, False), ("linux", object(), False)):
            with self.subTest(platform=platform, package=package), patch.object(sys, "platform", platform), \
                    patch("codemap.launcher.find_spec", return_value=package):
                self.assertIs(launcher.tray_wanted(arguments()), expected)

    @unittest.skipUnless(sys.platform == "win32", "только Windows")
    def test_console_python_hands_over_to_the_windowless_one(self):
        with TemporaryDirectory() as folder, patch("codemap.launcher.subprocess.Popen") as started:
            (Path(folder) / "pythonw.exe").touch()
            with patch.object(sys, "executable", str(Path(folder) / "python.exe")):
                self.assertTrue(launcher.leave_console(Path(folder), ["--port", "9000"]))
            self.assertEqual(started.call_args.args[0][0], str(Path(folder) / "pythonw.exe"))
            self.assertEqual(started.call_args.args[0][2:], ["--port", "9000"])
            started.reset_mock()
            with patch.object(sys, "executable", str(Path(folder) / "pythonw.exe")):
                self.assertFalse(launcher.leave_console(Path(folder), []))
            started.assert_not_called()

    @unittest.skipUnless(sys.platform == "win32", "только Windows")
    def test_git_opens_no_window_when_the_program_has_none(self):
        done = subprocess.CompletedProcess(["git"], 0, b"", b"")
        with patch("subprocess.run", return_value=done) as started:
            repository.run_git(["--version"], directory=Path("."))
            launcher.git_works()
        self.assertEqual([call.kwargs["creationflags"] for call in started.call_args_list], [subprocess.CREATE_NO_WINDOW] * 2)

    def test_checks_and_no_tray_keep_the_console(self):
        self.assertFalse(launcher.tray_wanted(arguments(self_check=True, tray=True)))
        self.assertFalse(launcher.tray_wanted(arguments(no_tray=True, tray=True)))

    def test_explicit_flag_turns_it_on(self):
        self.assertTrue(launcher.tray_wanted(arguments(tray=True)))

    def test_built_windows_app_uses_it_but_the_console_build_does_not(self):
        with patch.object(sys, "frozen", True, create=True), patch.object(sys, "platform", "win32"):
            with patch.object(sys, "executable", r"C:\CodeMap\CodeMap.exe"):
                self.assertTrue(launcher.tray_wanted(arguments()))
            with patch.object(sys, "executable", r"C:\CodeMap\CodeMap-console.exe"):
                self.assertFalse(launcher.tray_wanted(arguments()))


if __name__ == "__main__":
    unittest.main()
