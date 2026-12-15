import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from codemap import repository

# Подмена os.name на "nt" ломает Path(...) на Linux и macOS (pathlib выбирает класс по os.name),
# поэтому код приложения получает конкретный класс пути, созданный до подмены.
CONCRETE_PATH = type(Path())


class GitOnPathTest(unittest.TestCase):
    def test_git_in_the_usual_windows_folder_is_added_to_path_when_it_is_missing(self):
        with TemporaryDirectory() as program_files:
            cmd = Path(program_files) / "Git" / "cmd"
            cmd.mkdir(parents=True)
            (cmd / "git.exe").write_bytes(b"")
            environment = {"PATH": "C:\\Windows", "ProgramFiles": program_files}
            with patch.object(repository.os, "name", "nt"), patch.dict(os.environ, environment, clear=True), \
                    patch.object(repository, "Path", CONCRETE_PATH), \
                    patch("codemap.repository.shutil.which", return_value=None):
                repository.ensure_git_on_path()
                self.assertTrue(os.environ["PATH"].startswith(str(cmd) + os.pathsep))

    def test_path_is_left_alone_when_git_is_found_or_not_installed_anywhere(self):
        with TemporaryDirectory() as program_files:
            environment = {"PATH": "C:\\Windows", "ProgramFiles": program_files}
            with patch.object(repository.os, "name", "nt"), patch.dict(os.environ, environment, clear=True), \
                    patch.object(repository, "Path", CONCRETE_PATH):
                with patch("codemap.repository.shutil.which", return_value="C:\\git\\git.exe"):
                    repository.ensure_git_on_path()
                with patch("codemap.repository.shutil.which", return_value=None):
                    repository.ensure_git_on_path()
                self.assertEqual(os.environ["PATH"], "C:\\Windows")


if __name__ == "__main__":
    unittest.main()
