import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from codemap import glossary, qa, repository, search, storage

FILES = [
    repository.SourceFile("models.py", "from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Point:\n    x: int\n    y: int\n"),
    repository.SourceFile("timing.py", "import functools\nimport time\n\n\ndef timed(func):\n    @functools.wraps(func)\n    def wrapper(*args):\n        start = time.perf_counter()\n        return func(*args)\n    return wrapper\n"),
    repository.SourceFile("errors.py", "class AppError(Exception):\n    pass\n\n\ndef fail():\n    raise AppError('boom')\n"),
    repository.SourceFile("stream.py", "def lines(path):\n    with open(path) as handle:\n        for line in handle:\n            yield line\n"),
    repository.SourceFile("notes.py", "# plain module without special words\nVALUE = 1\n"),
]


class GlossaryTest(unittest.TestCase):
    def words(self, text):
        return qa.search_query(text)

    def test_russian_names_expand_to_the_code_that_spells_them(self):
        self.assertIn('"dataclass"', self.words("где используется датакласс"))
        self.assertIn('"wraps"', self.words("как работает декоратор"))
        self.assertIn('"yield"', self.words("потоковый генератор строк"))
        self.assertIn('"__enter__"', self.words("контекстный менеджер"))
        self.assertIn('"raise"', self.words("где бросается исключение"))

    def test_a_short_word_does_not_match_inside_a_longer_one(self):
        words = self.words("датакласс")
        self.assertNotIn('"datetime"', words)
        self.assertIn('"datetime"', self.words("дата и время"))
        self.assertNotIn('"lock"', self.words("локальная переменная"))

    def test_the_original_words_stay_and_extras_are_limited(self):
        words = self.words("исключения ошибки тесты логирование файл чтение запись база данных sqlite")
        self.assertIn('"исключения"', words)
        extra = glossary.expand(["исключения", "ошибки", "тесты", "логирование", "файл", "чтение", "запись", "sqlite"])
        self.assertLessEqual(len(extra), glossary.EXPANSION_LIMIT)

    def test_table_is_well_formed(self):
        for prefixes, terms in glossary.RUSSIAN_CODE_TERMS:
            self.assertIsInstance(prefixes, tuple)
            self.assertIsInstance(terms, tuple)
            self.assertTrue(terms)
            for prefix in prefixes:
                self.assertNotIn(" ", prefix)
                self.assertEqual(prefix, prefix.casefold())


class SearchByRussianNameTest(unittest.TestCase):
    def setUp(self):
        self.database = Path(self.enterContext(TemporaryDirectory())) / "glossary.sqlite3"
        storage.initialize(self.database)
        storage.save_snapshot(self.database, "fixture/glossary", "6" * 40, FILES)

    def paths(self, query):
        hits = search.find(self.database, "fixture/glossary", "6" * 40, query, mode="text")
        return [hit.path for hit in hits]

    def test_dataclass_is_found_by_its_russian_name(self):
        self.assertEqual(self.paths("датакласс")[0], "models.py")

    def test_decorator_exception_and_generator_are_found_too(self):
        self.assertEqual(self.paths("декоратор")[0], "timing.py")
        self.assertEqual(self.paths("исключение")[0], "errors.py")
        self.assertIn("stream.py", self.paths("генератор строк файла"))

    def test_an_unknown_word_still_finds_nothing(self):
        self.assertEqual(self.paths("абракадабра"), [])


if __name__ == "__main__":
    unittest.main()
