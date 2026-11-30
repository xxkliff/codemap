<h1 align="center">CodeMap</h1>

<p align="center">
  <b>Локальное веб-приложение для изучения Python-репозиториев на GitHub</b><br>
  Курсовой проект по фундаментальной информатике
</p>

<p align="center">
  <a href="#о-проекте">О проекте</a> · <a href="#возможности">Возможности</a> · <a href="#запуск">Запуск</a>
</p>

<p align="center">
  <img src="docs/screenshot.jpg" alt="Интерфейс CodeMap с деревом файлов, исходным кодом и картой проекта" width="100%">
</p>

## О проекте

CodeMap помогает разобраться в незнакомом Python-репозитории, когда непонятно, с какого файла начать. Вставьте ссылку на проект и задайте вопрос вроде "Где проверяются входные данные?". Ответ можно сверить с исходником по ссылкам на строки конкретного коммита. Карта объясняет назначение частей проекта, а граф показывает, какие модули импортируют друг друга.

## Возможности

- Фоновый импорт публичных репозиториев GitHub и повторное открытие сохранённых снимков.
- Смысловой поиск по коду с подсвеченным предпросмотром и переключением режима.
- Просмотр Markdown и исходного текста с номерами строк.
- Вопросы по коду с историей ответов и ссылками на строки конкретного коммита.
- ИИ-карта проекта и путеводитель с точками входа и порядком чтения.
- Граф импортов с поиском модулей, выделением связей и раскладкой по слоям.
- Светлая и тёмная темы с запоминанием выбора.

## Запуск

### Портативная версия (Windows, Linux, macOS)

Откройте вкладку Actions, запустите workflow «Portable build» (Run workflow) и скачайте архив своей системы из раздела Artifacts. При публикации тега `v*` архивы прикрепляются к релизу.

| Система | Архив | Запуск |
|---|---|---|
| Windows | `CodeMap-portable-windows.zip` | распаковать, запустить `CodeMap.exe` (Git встроен) |
| Linux (x86-64) | `CodeMap-portable-linux.tar.gz` | `tar -xzf ...`, затем `./CodeMap` в терминале |
| macOS (Apple Silicon) | `CodeMap-portable-macos.zip` | распаковать, дважды щёлкнуть `start-codemap.command` |

На Linux и macOS нужен установленный Git (`sudo apt install git` или `xcode-select --install`). Программа не подписана цифровой подписью, поэтому Windows SmartScreen и macOS Gatekeeper предупреждают при первом запуске: подробности в файле `ЧИТАЙ-МЕНЯ.txt` внутри архива. Сборки для Mac с процессором Intel нет: на них запускайте из исходников.

При первом запуске вставьте ключ API [DeepSeek](https://platform.deepseek.com/api_keys), браузер откроется сам. Ключ, база снимков и настройки лежат рядом с программой в `settings.env` и `data`. Сменить ключ можно правкой `settings.env` или флагом `--set-key`.

Какая модель отвечает, выбирается кнопкой «Модель» вверху страницы: облачная (DeepSeek или другой OpenAI-совместимый провайдер) или локальная (Ollama). Выбор сохраняется между запусками, а значение по умолчанию задаёт `CODEMAP_LLM_PROVIDER=cloud|local`. Ответы на вопросы, планирование поиска, ИИ-карта и описания файлов работают с обеими моделями одинаково: остальному приложению всё равно, кто ему отвечает. Для локальной модели `CODEMAP_OLLAMA_MODEL` задаёт её имя.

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
git clone https://github.com/xxkliff/codemap.git
cd codemap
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
git clone https://github.com/xxkliff/codemap.git
cd codemap
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
ollama pull qwen3:4b
ollama pull qwen3-embedding:0.6b
CODEMAP_OLLAMA_MODEL=qwen3:4b CODEMAP_EMBEDDING_MODEL=qwen3-embedding:0.6b python -m uvicorn codemap.app:app --host 127.0.0.1 --port 8000
```

**Windows (PowerShell)**

```powershell
git clone https://github.com/xxkliff/codemap.git
cd codemap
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
