<h1 align="center">CodeMap</h1>

<p align="center">
  <b>Локальное веб-приложение для изучения Python-репозиториев на GitHub</b><br>
  Курсовой проект по фундаментальной информатике
</p>

<p align="center">
  <a href="#о-проекте">О проекте</a> · <a href="#возможности">Возможности</a> · <a href="#как-это-выглядит">Как это выглядит</a> · <a href="#запуск">Запуск</a> · <a href="https://github.com/h44i/codemaptest/releases/latest">Скачать</a>
</p>

<p align="center">
  <img src="docs/screenshot.jpg" alt="Обзор репозитория в CodeMap: дерево файлов, главные файлы и ответ на вопрос со ссылками на строки" width="100%">
</p>

## О проекте

CodeMap помогает разобраться в незнакомом Python-репозитории, когда непонятно, с какого файла начать. Вставьте ссылку на проект и задайте вопрос вроде "Где проверяются входные данные?". Ответ можно сверить с исходником по ссылкам на строки конкретного коммита. Обзор подсказывает, с чего начать, маршрут проводит по коду на примере, а граф показывает, какие модули импортируют друг друга.

## Возможности

- Фоновый импорт публичных репозиториев GitHub и повторное открытие сохранённых снимков.
- Смысловой поиск по коду с подсвеченным предпросмотром и переключением режима.
- Просмотр Markdown и исходного текста с номерами строк.
- Вопросы по коду с историей ответов и ссылками на строки конкретного коммита. На посторонние вопросы приложение не отвечает.
- Кнопка «Спросить у DeepWiki»: тот же вопрос уходит на внешний MCP-сервер, ответ показывается отдельно и помечен как непроверенный ([docs/mcp.md](docs/mcp.md)).
- Вкладка «Обзор»: точка входа, главные файлы и готовые вопросы к ИИ.
- Вкладка «Маршрут»: ИИ выбирает простой пример работы проекта и проводит по коду шаг за шагом, с настоящими фрагментами и объяснением.
- Граф импортов в двух видах: «Схема» по слоям и «Свободно» с картой блоков. Нажатие на блок или стрелку показывает объяснение ИИ: зачем нужна эта часть или эта связь.
- ИИ-карта проекта, путеводитель с точками входа и порядком чтения, ход выполнения.
- Три темы: графит (по умолчанию), светлая и тёмная. Выбор запоминается.

## Как это выглядит

Снимки сделаны на репозитории `pallets/itsdangerous` с облачной моделью.

**Маршрут по проекту**

<img src="docs/route.jpg" alt="Шаг маршрута: объяснение метода dumps и фрагмент его кода с подсветкой" width="100%">

**Карта блоков и объяснение связи**

<img src="docs/graph.jpg" alt="Граф в виде блоков и объяснение ИИ, зачем блок подписи связан с блоком ошибок" width="100%">

**Ответ и проверка источника**

<img src="docs/code.jpg" alt="Ответ на вопрос о проверке подписи и открытые по ссылке строки 20–28 файла signer.py" width="100%">

## Запуск

### Портативная версия (Windows, Linux, macOS)

Скачайте архив своей системы из [последнего релиза](https://github.com/h44i/codemaptest/releases/latest). Архивы собирает workflow «Portable build» при публикации тега `v*`; его можно запустить и вручную на вкладке Actions. GitHub не всегда выделяет машину для сборки под macOS: если такого архива в релизе нет, запускайте из исходников.

| Система | Архив | Запуск |
|---|---|---|
| Windows | `CodeMap-portable-windows.zip` | распаковать, запустить `CodeMap.exe` (Git встроен) |
| Linux (x86-64) | `CodeMap-portable-linux.tar.gz` | `tar -xzf ...`, затем `./CodeMap` в терминале |
| macOS (Apple Silicon) | `CodeMap-portable-macos.zip` | распаковать, дважды щёлкнуть `start-codemap.command` |

На Linux и macOS нужен установленный Git (`sudo apt install git` или `xcode-select --install`). Программа не подписана цифровой подписью, поэтому Windows SmartScreen и macOS Gatekeeper предупреждают при первом запуске: подробности в файле `ЧИТАЙ-МЕНЯ.txt` внутри архива. Сборки для Mac с процессором Intel нет: на них запускайте из исходников.

При первом запуске вставьте ключ API [DeepSeek](https://platform.deepseek.com/api_keys), браузер откроется сам. Ключ, база снимков и настройки лежат рядом с программой в `settings.env` и `data`. Сменить ключ можно правкой `settings.env` или флагом `--set-key`.

Какая модель отвечает, выбирается кнопкой «Модель» вверху страницы: облачная (DeepSeek или другой OpenAI-совместимый провайдер) или локальная (Ollama). Выбор сохраняется между запусками, а значение по умолчанию задаёт `CODEMAP_LLM_PROVIDER=cloud|local`. Ответы на вопросы, планирование поиска, ИИ-карта, маршрут и объяснения файлов, блоков и связей работают с обеими моделями одинаково: остальному приложению всё равно, кто ему отвечает. Для локальной модели `CODEMAP_OLLAMA_MODEL` задаёт её имя.

Модель по умолчанию `deepseek-flash`. Другая модель или любой OpenAI-совместимый провайдер задаются в `settings.env`: `CODEMAP_LLM_BASE_URL`, `CODEMAP_LLM_MODEL`. Смысловой поиск в этом режиме отключён, поиск идёт по словам.

С облачной моделью ответы подробные: сначала прямой ответ, затем шаги по порядку выполнения; модель видит последние три вопроса диалога и связи между файлами из графа импортов. Каждая цитата по-прежнему проверяется по строкам снимка. Короткие ответы в одну-две фразы возвращает `CODEMAP_ANSWER_STYLE=short` в `settings.env`.

**Из исходников на любой системе** (Python 3.12 и Git):

```bash
pip install -r requirements.txt
python run_codemap.py
```

Лаунчер так же спросит ключ и откроет браузер. Локально собрать архив можно командой `pip install pyinstaller && pyinstaller codemap.spec`.

### Docker Compose

Установите Git и запустите Docker Desktop или Docker Engine с [плагином Docker Compose](https://docs.docker.com/compose/install/).

```bash
git clone https://github.com/h44i/codemaptest.git
cd codemaptest
docker compose up --build --wait -d
docker compose exec ollama ollama pull qwen3:4b
docker compose exec ollama ollama pull qwen3-embedding:0.6b
```

Compose запускает CodeMap и Ollama. Две команды `pull` загружают модели для ответов, карты и смыслового поиска при первой установке.

Откройте [127.0.0.1:8002](http://127.0.0.1:8002/) и вставьте ссылку на публичный Python-репозиторий. Команда `docker compose down` останавливает сервисы и сохраняет снимки и модели в томах. Порт можно изменить через `CODEMAP_PORT`.

<details>
<summary>Локальный запуск без Docker</summary>

Нужны Git и Python 3.12. Для вопросов и ИИ-карты установите и запустите [Ollama](https://ollama.com/download).

**macOS**

```bash
git clone https://github.com/h44i/codemaptest.git
cd codemaptest
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
ollama pull qwen3:4b
ollama pull qwen3-embedding:0.6b
CODEMAP_OLLAMA_MODEL=qwen3:4b CODEMAP_EMBEDDING_MODEL=qwen3-embedding:0.6b python -m uvicorn codemap.app:app --host 127.0.0.1 --port 8000
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/h44i/codemaptest.git
cd codemaptest
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
ollama pull qwen3:4b
ollama pull qwen3-embedding:0.6b
$env:CODEMAP_OLLAMA_MODEL = 'qwen3:4b'
$env:CODEMAP_EMBEDDING_MODEL = 'qwen3-embedding:0.6b'
.\.venv\Scripts\python.exe -m uvicorn codemap.app:app --host 127.0.0.1 --port 8000
```

Откройте [127.0.0.1:8000](http://127.0.0.1:8000/).

</details>

За один импорт можно загрузить до 1000 файлов, 50 000 строк и 8 МБ текста.

Смысловой поиск используется по умолчанию и помогает подбирать код для ответов. При недоступной модели сервис ищет по словам. [Оценка поиска](eval/README.md)

Рабочая область написана на React, серверная часть использует Python, FastAPI, SQLite и Ollama. Сборка React включена в репозиторий. После правок компонентов её можно обновить командами `npm ci --prefix frontend` и `npm run build --prefix frontend`.

## Проверки

```bash
pip install -r requirements-dev.txt
python tests/run_parallel.py
npm ci --prefix frontend
npm test --prefix frontend
```

## Исследование пользователей

Онлайн-опрос 21 человека, выводы и изменения в продукте: [docs/user-research.md](docs/user-research.md).

## Команда и роли

| Участник | Группа | Вклад |
| --- | --- | --- |
| Сидоренко И. А. | М8О-103БВ-26 | Граф импортов и карта блоков, объяснения блоков и связей, вкладки «Маршрут» и «Обзор», кнопка DeepWiki, портативная сборка и релиз |
| Козинов С. А. | М8О-102БВ-26 | Первая версия приложения: импорт и хранение снимков, поиск по коду и путеводитель, интерфейс на React, Docker Compose и CI, свой скилл |
| Тюрин А. В. | М8О-102БВ-26 | Опрос пользователей и выводы по нему, тестирование приложения, отчёт и презентация |

Работа велась по цепочке ролей, каждая оставляла файл для следующей:

| Роль | Участник | Результат | Файл |
| --- | --- | --- | --- |
| Аналитик | Тюрин А. В. | Требования и критерии приёмки | [docs/spec.md](docs/spec.md) |
| Дизайнер | Козинов С. А., Сидоренко И. А. | Описание интерфейса; перед правками UI агент обязан его прочитать (см. `AGENTS.md`) | [ui.md](ui.md) |
| Разработчик | Козинов С. А., Сидоренко И. А. | Код приложения | `codemap/`, `frontend/` |
| Тестировщик | Тюрин А. В. | Отчёт проверки | [docs/review.md](docs/review.md) |

Документы аналитика и тестировщика составлены с помощью агента Claude Code.

Свой скилл: [codemap-citation-check](.agents/skills/codemap-citation-check/SKILL.md) проверяет, что ссылка на строки подтверждает утверждение в ответе. Пример применения: [docs/citation-check.md](docs/citation-check.md). Субагенты в `.codex/agents` взяты из проекта VoltAgent awesome-codex-subagents (лицензия MIT).

## Сторонние MCP

В проекте подключены DeepWiki и Microsoft Learn (`.vscode/mcp.json`). Как воспроизвести, скриншот вызова и результат сравнения: [docs/mcp.md](docs/mcp.md).

Вызов DeepWiki из CodeMap: ответ и блок «Как вызван MCP» с сервером, инструментом и аргументами.

<img src="docs/mcp-deepwiki.png" alt="Ответ DeepWiki на вопрос о проверке формата версии и аргументы вызова ask_wiki_question" width="384">
