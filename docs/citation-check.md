# Применение скилла codemap-citation-check

Проверен ответ CodeMap на вопрос «Где проверяется подпись?» по снимку `pallets/itsdangerous`, тот же, что на [главном скриншоте](screenshot.jpg). Проверку по шагам [скилла](../.agents/skills/codemap-citation-check/SKILL.md) провёл агент Claude Code, код репозитория не запускался.

- Снимок: `672971d66a2ef9f85151e53283113f33d642dabd`.
- Источник кода: локальный клон репозитория, файлы прочитаны через `git ls-tree` и `git show` на этом SHA.

| Ссылка | Путь в дереве коммита | Диапазон в пределах файла | Что подтверждает |
| --- | --- | --- | --- |
| [signer.py, 20–28](https://github.com/pallets/itsdangerous/blob/672971d66a2ef9f85151e53283113f33d642dabd/src/itsdangerous/signer.py#L20-L28) | есть | да, в файле 266 строк | `SigningAlgorithm.get_signature` (20–22) и `verify_signature`, который сравнивает подписи через `hmac.compare_digest` (24–28). Подтверждено |
| [signer.py, 36–37](https://github.com/pallets/itsdangerous/blob/672971d66a2ef9f85151e53283113f33d642dabd/src/itsdangerous/signer.py#L36-L37) | есть | да | `NoneAlgorithm.get_signature` возвращает `b""`. Подтверждено |
| [serializer.py, 10–11](https://github.com/pallets/itsdangerous/blob/672971d66a2ef9f85151e53283113f33d642dabd/src/itsdangerous/serializer.py#L10-L11) | есть | да, в файле 404 строки | Строка 11: `from .signer import Signer`. Подтверждено |
| [timed.py, 22](https://github.com/pallets/itsdangerous/blob/672971d66a2ef9f85151e53283113f33d642dabd/src/itsdangerous/timed.py#L22) | есть | да, в файле 228 строк | `class TimestampSigner(Signer)`. Подтверждено |

## Чего ссылки не подтверждают

Ответ заканчивается выводом, что проверка подписи «в итоге опирается на `verify_signature` из `signer.py`». Ни один из четырёх диапазонов этого не показывает: импорт и наследование сами по себе вызова не означают.

В коде вывод верен, но путь другой: `Signer.verify_signature` начинается в строке 227 того же файла и в строке 239 вызывает `self.algorithm.verify_signature`. Ответ не назвал этот метод и привёл только метод алгоритма. Для полного подтверждения нужна ссылка на [строки 227–241](https://github.com/pallets/itsdangerous/blob/672971d66a2ef9f85151e53283113f33d642dabd/src/itsdangerous/signer.py#L227-L241).

Приложение проверяет, что цитируемые строки есть в найденных фрагментах. Следует ли из них утверждение, оно не проверяет, поэтому этот шаг нужен отдельно.
