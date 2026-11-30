"""Русские слова из вопросов и поиска -> то, как это записано в Python-коде.

Ключ: начала слов (падежи и числа отбрасываются началом слова; «=» на конце означает точное слово). Значение: то, что искать в коде.
Поиск идёт по словам, поэтому `@dataclass` записан как `dataclass`: знак @ в индексе не хранится.
"""

RUSSIAN_CODE_TERMS = (
    # Типы данных и приведение
    (("преобраз", "конверт", "привод", "привест"), ("convert", "cast", "type_cast_value")),
    (("разбор", "разбира", "парс"), ("parse", "parser")),
    (("опци", "параметр"), ("option", "parameter")),
    (("аргумент",), ("argument", "arg")),
    (("значен",), ("value",)),
    (("целочис", "целое", "целых", "целый", "целым", "целого"), ("int", "integer", "intparamtype")),
    (("строк",), ("str", "string")),
    (("вещественн", "дробн"), ("float",)),
    (("булев", "логическ"), ("bool", "boolean")),
    (("кортеж",), ("tuple", "namedtuple")),
    (("словар",), ("dict", "mapping")),
    (("списк",), ("list",)),
    (("множеств",), ("set", "frozenset")),
    (("байт",), ("bytes", "bytearray")),
    (("перечислен", "енум", "энум"), ("enum", "Enum", "auto")),
    # Классы и объекты
    (("датакласс", "дейтакласс", "дата-класс"), ("dataclass", "dataclasses", "field", "frozen")),
    (("класс",), ("class",)),
    (("наслед", "родител", "потомок", "подкласс", "суперкласс", "базов"), ("class", "super", "base", "inherit")),
    (("конструктор", "инициализ"), ("__init__", "init", "__new__")),
    (("метод",), ("def", "method", "self")),
    (("свойств", "геттер", "сеттер"), ("property", "setter", "getter")),
    (("статическ",), ("staticmethod",)),
    (("классметод",), ("classmethod", "cls")),
    (("абстракт",), ("abstract", "abstractmethod", "ABC")),
    (("протокол",), ("Protocol", "protocol")),
    (("слот",), ("__slots__", "slots")),
    (("магическ", "дандер"), ("__init__", "__repr__", "__eq__", "__str__")),
    (("сравнен",), ("__eq__", "__lt__", "compare", "eq")),
    (("представлен", "строковое"), ("__repr__", "__str__", "repr")),
    (("хеш", "хэш"), ("hash", "__hash__")),
    # Функции и управление потоком
    (("декоратор",), ("decorator", "wraps", "functools")),
    (("функци",), ("def", "function")),
    (("лямбд",), ("lambda",)),
    (("замыкан",), ("closure", "nonlocal")),
    (("рекурс",), ("recursion", "recursive")),
    (("генератор", "yield", "ленив"), ("yield", "generator")),
    (("итератор", "итерац", "перебор"), ("iter", "iterator", "__iter__", "__next__", "for")),
    (("цикл",), ("for", "while", "loop")),
    (("услови", "ветвлен"), ("if", "elif", "else")),
    (("паттерн-матчинг", "match="), ("match", "case")),
    (("контекстн", "менеджер"), ("with", "contextmanager", "__enter__", "__exit__")),
    (("асинхрон", "корутин", "ожидан"), ("async", "await", "asyncio", "coroutine")),
    (("параллел", "многопоточ", "поток"), ("thread", "threading", "concurrent", "pool")),
    (("процесс",), ("process", "multiprocessing", "subprocess")),
    (("кэш", "кеш", "мемоиз"), ("cache", "lru_cache", "cached_property")),
    (("замер", "таймер", "длительн"), ("time", "perf_counter", "timeit")),
    # Ошибки и проверки
    (("исключен", "ошибк", "ошибоч"), ("exception", "error", "raise", "try", "except")),
    (("бросить", "бросает", "выбрас"), ("raise",)),
    (("перехват",), ("except", "try", "finally")),
    (("утвержден", "ассерт"), ("assert",)),
    (("валидац", "валидатор"), ("validate", "validator", "check")),
    (("предупрежд",), ("warn", "warning", "warnings")),
    (("логирован", "логгер", "журнал"), ("logging", "logger", "log")),
    (("отладк", "дебаг"), ("debug", "breakpoint", "pdb")),
    # Структура проекта
    (("импорт",), ("import", "from")),
    (("модул",), ("module", "import")),
    (("пакет",), ("package", "__init__")),
    (("запуск", "главн"), ("main", "__main__", "entry_points", "if __name__")),
    (("глобальн",), ("global",)),
    (("констант",), ("const", "final")),
    (("конфиг", "настройк"), ("config", "settings", "options")),
    (("окружен",), ("environ", "getenv", "env")),
    (("типизац", "аннотац"), ("typing", "annotation", "TypeVar", "Optional")),
    (("обобщен", "дженерик"), ("Generic", "TypeVar")),
    # Тесты
    (("тест",), ("test", "assert", "pytest", "unittest")),
    (("фикстур",), ("fixture", "pytest")),
    (("мок=", "моки=", "мока=", "заглушк", "подмен"), ("mock", "patch", "monkeypatch", "MagicMock")),
    (("параметризац",), ("parametrize",)),
    # Данные, файлы, ввод-вывод
    (("файл",), ("open", "path", "file", "pathlib")),
    (("чтени", "прочит", "считыва"), ("read", "readline", "load")),
    (("запис", "сохран"), ("write", "dump", "save")),
    (("путь", "пути", "каталог", "папк", "директори"), ("path", "pathlib", "Path", "directory", "dir")),
    (("кодировк",), ("encoding", "utf", "decode", "encode")),
    (("построчн", "поточн"), ("stream", "readline", "iterate", "yield")),
    (("сериализ", "десериализ"), ("serialize", "dump", "dumps", "load", "loads", "json")),
    (("джейсон", "json"), ("json", "loads", "dumps")),
    (("csv", "таблиц"), ("csv", "DictReader", "reader", "writer")),
    (("регулярн", "регэксп"), ("re", "regex", "compile", "pattern", "match")),
    (("дат=", "даты=", "дату=", "дате=", "датой=", "времен", "время="), ("datetime", "date", "time", "timedelta")),
    (("случайн",), ("random", "choice", "randint")),
    (("математ", "корень", "степен"), ("math", "sqrt", "pow")),
    (("статистик", "среднее", "медиан", "дисперс"), ("statistics", "mean", "median", "variance")),
    (("сумм",), ("sum", "total")),
    (("максим", "наибольш"), ("max", "maximum")),
    (("миним", "наименьш"), ("min", "minimum")),
    (("сортир", "упорядоч"), ("sort", "sorted", "key")),
    (("фильтр",), ("filter", "where")),
    (("группиров",), ("groupby", "defaultdict", "Counter", "group")),
    (("счётчик", "счетчик", "подсчёт", "подсчет"), ("Counter", "count", "counter")),
    (("копир", "копия"), ("copy", "deepcopy")),
    (("уникальн", "дубликат", "повтор"), ("set", "unique", "dedupe", "duplicate")),
    # Командная строка, сеть, база
    (("командн", "консол", "терминал"), ("argparse", "argv", "cli", "click", "ArgumentParser", "sys")),
    (("флаг",), ("flag", "store_true", "argparse")),
    (("запрос",), ("request", "query", "get", "post")),
    (("ответ",), ("response", "reply", "answer")),
    (("маршрут", "эндпоинт", "ручк"), ("route", "router", "endpoint", "app")),
    (("сервер",), ("server", "app", "serve")),
    (("клиент",), ("client", "session")),
    (("бд=", "скл=", "sql", "sqlite", "субд"), ("database", "sqlite", "sqlite3", "sql", "connection", "cursor")),
    (("транзакц",), ("transaction", "commit", "rollback")),
    (("соединен", "подключен"), ("connect", "connection")),
    (("обработчик", "хендлер"), ("handler", "handle", "callback")),
    (("промежуточ", "мидлвар"), ("middleware",)),
    (("событ",), ("event", "emit", "on_")),
    (("очеред",), ("queue", "deque", "Queue")),
    (("стек=",), ("stack", "append", "pop")),
    (("блокиров", "мьютекс", "лок="), ("lock", "Lock", "mutex", "semaphore")),
    (("таймаут", "тайм-аут"), ("timeout",)),
    (("ретрай",), ("retry", "retries", "backoff")),
    (("шифр", "хеширован", "пароль"), ("hash", "hashlib", "encrypt", "password")),
    (("токен", "авториз", "аутентиф"), ("token", "auth", "authenticate", "login")),
    (("отчёт", "отчет", "вывод"), ("report", "print", "format", "render", "output")),
    (("шаблон",), ("template", "render")),
    (("плагин", "расширен"), ("plugin", "extension", "register")),
    (("регистр",), ("register", "registry")),
    (("фабрик",), ("factory", "create")),
    (("синглтон", "одиночк"), ("singleton", "instance")),
    (("наблюдател", "подписк"), ("observer", "subscribe", "listener")),
)

# At most this many extra search words are added for a query, so the question's own words keep their weight.
EXPANSION_LIMIT = 14


def matches(word: str, prefix: str) -> bool:
    """Начало слова; «=» на конце требует точного слова (так «дат» не цепляет «датакласс»)."""
    return word == prefix[:-1] if prefix.endswith("=") else word.startswith(prefix)


def expand(words: list[str], limit: int = EXPANSION_LIMIT) -> list[str]:
    """Слова кода, которые стоят за русскими словами запроса; порядок по первому появлению."""
    found = {}
    for prefixes, alternatives in RUSSIAN_CODE_TERMS:
        if any(matches(word, prefix) for word in words for prefix in prefixes):
            for term in alternatives:
                found.setdefault(term)
    return list(found)[:limit]
