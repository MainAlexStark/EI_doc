# EI_doc

Документооборот поверочных работ ООО «Единица Измерения».
Заменяет десктопное приложение EI_protocols (PyQt6 + Excel COM) и поглощает EI_HUB.

Документация: [архитектура](docs/architecture.md) · [нумерация протоколов](docs/numbering.md) ·
[условия поверки](docs/conditions.md) · [измерения](docs/measurements.md) ·
[журнал и нормоконтроль](docs/journal.md) ·
[аттестация ИО](docs/attestation.md) · [командировки и закупки](docs/trips.md) · [панель руководства](docs/control.md).

## Состояние

[![CI](https://github.com/MainAlexStark/EI_doc/actions/workflows/ci.yml/badge.svg)](https://github.com/MainAlexStark/EI_doc/actions/workflows/ci.yml)

Кабинет фирмы целиком: от заявки до протокола и выдачи приборов. Что есть сейчас:

- **Протоколы и журнал.** Поверки, сервис нумерации (номера по времени поверки, сброс 1 января,
  подномера 00772/1 для вставок задним числом), журнал погоды, калькулятор счётчиков воды с
  золотыми тестами против Excel, ввод измерений с экрана и со скана бланка, печать Typst-шаблоном,
  веб-журнал с выгрузкой в `.xlsx` формата ФИФ ОЕИ, экран нормоконтроля, импорт старого журнала.
- **Справочники.** Типы СИ с подсказкой из реестра ФИФ, эталоны, методики, версионируемые шаблоны
  протоколов, шаблоны аттестации ИО.
- **Заявки и выезды** (бывший EI_Hub): публичная форма заявки и сайт фирмы, роутинг заявок, работа
  по городу, командировки с картой и маршрутом, закупки, приёмки приборов от организаций.
- **Команда.** Задачи, график, сотрудники, уведомления на почту и в Telegram, почта фирмы в кабинете.
- **Ассистент-метролог** (вкладка «Ассистент», сервис `agent/`).
- **Панель руководства**, офлайн-PWA для поверителя в поле, аудит изменений (`django-simple-history`).
- docker compose: gunicorn, Celery worker + beat, PostgreSQL, Redis за общим Caddy; фронт собирается
  в тот же образ и отдаётся Django через whitenoise.

Проверки: ~800 тестов backend (на PostgreSQL), сквозные сценарии Playwright, тесты и офлайн-evals
агента — всё гоняется в [CI](#проверки-и-ci) на каждый PR.

**До запуска в прод не закрыто:** бэкапы базы, политика по 152-ФЗ, сверка ФИФ с живым API
(`fif_probe` на сервере), настоящие диапазоны погоды и почта (SMTP) на сервере.

## Запуск

```bash
cp .env.example .env
python -c "import secrets; print(secrets.token_urlsafe(64))"   # положить в SECRET_KEY
docker compose up -d --build
docker compose exec web python manage.py createsuperuser
```

Наружу ничего не выставлено (см. «Развёртывание на VPS» — публично торчит
только Caddy); для локальной проверки раскомментируйте `ports` у `web` в
`docker-compose.yml`. Тогда админка — `http://localhost:8000/admin/`,
схема API — `/api/docs/`.

## Развёртывание на VPS

Тем же способом, что и MCP-серверы (`ozon-seller-mcp`, `k8s-mcp`): общий Caddy
на машину, один Caddyfile на все сервисы, TLS от Let's Encrypt сам.

```bash
git clone https://github.com/MainAlexStark/EI_doc.git
cd EI_doc
./deploy.sh eidoc.example.com
docker compose exec web python manage.py createsuperuser
```

Скрипт заведёт `.env` из примера, сгенерирует `SECRET_KEY` и пароль БД,
пропишет домен в `ALLOWED_HOSTS`/`CSRF_TRUSTED_ORIGINS`, поднимет (или
переиспользует) общий Caddy в `/opt/infrastructure`, соберёт и запустит
сервер и дождётся ответа `/healthz` по HTTPS.

```bash
./deploy.sh update      # обновить до свежего коммита, с откатом при неудаче
./deploy.sh status      # что запущено и отвечает ли /healthz
./deploy.sh logs
./deploy.sh secrets     # где лежат пароли и адрес
```

Секреты живут в `.env` в корне репозитория (права 600) — тот же файл, что
читает локальная разработка без Docker, повторный запуск `./deploy.sh` их не
перевыпускает.

## Разработка без Docker

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r backend/requirements-dev.txt

cd backend
DJANGO_SETTINGS_MODULE=config.settings.local_sqlite python manage.py migrate
DJANGO_SETTINGS_MODULE=config.settings.local_sqlite python manage.py seed_catalog
DJANGO_SETTINGS_MODULE=config.settings.local_sqlite python manage.py seed_demo
DJANGO_SETTINGS_MODULE=config.settings.local_sqlite python manage.py runserver
```

Фронт отдельным процессом:

```bash
cd frontend && npm install && npm run dev    # http://localhost:5173
```

Витрина для интерфейса (заявки, выезды, приёмки, задачи):
`DJANGO_SETTINGS_MODULE=config.settings.local_sqlite python manage.py seed_showcase`.

Вход демо-данных: `metrolog@ei.test`, а после `seed_showcase` ещё `manager@ei.test`,
`owner@ei.test`, `verifier@ei.test` — пароль у всех `demo12345`. Оба `seed_*` работают
только при `DEBUG=True`.

## Проверки и CI

GitHub Actions (`.github/workflows/ci.yml`) на каждый PR и пуш в `master`:

| Задача | Что проверяет |
|---|---|
| Backend | `ruff`, согласованность миграций, весь `pytest` на PostgreSQL 16 |
| Frontend | `tsc` + `vite build` |
| E2E | Playwright: вход, журнал с поиском, новая приёмка — на собранном фронте и демо-базе |
| Agent | `ruff`, `pytest`, офлайн-evals |

Локально. Backend на SQLite, быстро (`select_for_update` и частичные уникальные индексы SQLite
не проверяет, поэтому CI гоняет PostgreSQL):

```bash
cd backend && pytest
```

Backend на PostgreSQL, как в CI (pytest-django сам создаст `test_<DB_NAME>`):

```bash
cd backend && DJANGO_SETTINGS_MODULE=config.settings.test_pg DB_HOST=localhost pytest -p no:cacheprovider
```

Сквозные сценарии: `e2e/serve.sh` сам поднимает Django с чистой демо-базой (`backend/e2e.sqlite3`)
и собранным фронтом.

```bash
cd frontend && npm run build
cd ../e2e && npm ci && npx playwright install chromium
PYTHON=../.venv/bin/python npx playwright test
```

Любая ошибка JavaScript на странице во время сценария роняет тест.

## Мониторинг ошибок

Выключен, пока не задан `SENTRY_DSN` в `.env`. Подходит Sentry или совместимый self-hosted
приёмник (GlitchTip, Bugsink) — DSN тот же по формату. Когда включён, туда уходят:

- непойманные исключения Django и Celery;
- всё, что пишется в журнал с уровнем ERROR, в том числе «Необработанная ошибка API [код]» —
  по коду из сообщения пользователю событие находится сразу;
- ошибки браузера: фронт шлёт их на `/api/core/client-errors/` (лимит на IP), сервер пишет
  в журнал логгером `frontend`. Без `SENTRY_DSN` они всё равно видны в `./deploy.sh logs`.

Персональные данные не отправляются: ни пользователь, ни IP, ни cookies, ни тело запроса,
адрес страницы — без query и hash. Доступность снаружи проверяет любой uptime-сервис по
`https://<домен>/healthz` (`?deep=1` — ещё и Redis).

## Импорт старого журнала

Маппинг под «Журнал учёта поверочных работ Стариков» уже готов:

```bash
python manage.py import_journal \
    --file "Журнал учёта поверочных работ Стариков.xlsx" \
    --mapping apps/verification/mappings/journal_starikov.json --dry-run
```

На журнале от 03.09.2026: прочитано 8126 строк, перенеслось 8073, отклонено 53 —
все из-за пустой графы «Модификация СИ», то есть у записи нет наименования СИ.

Сопоставление идёт по **первой строке заголовка**, а не по индексу столбца:
заголовки в журнале — многострочные описания полей формата ФИФ, и перестановка
колонок ничего не ломает. Для другого журнала: `--inspect` напечатает заголовки
и заготовку маппинга.

## Реестр ФИФ

Схема открытого API Аршина публично не документирована и из среды разработки
недоступна. Перед первым использованием подсказки типов СИ выполните **на сервере**:

```bash
python manage.py fif_probe --query СВК
```

Команда покажет фактические имена полей в ответе и скажет, каких соответствий не
хватает, — после чего `FIELD_ALIASES` в `apps/arshin/fif.py` уточняется одной правкой.

## Что нельзя делать в этом репозитории

- Класть `.env` в git. Секреты живут на сервере.
- Ставить на сервер Excel, LibreOffice или headless-браузер ради генерации документов.
- Присваивать номер протокола руками в обход `apps.verification.numbering`.
- Править подписанный протокол. Правка — это новая версия со ссылкой на предыдущую.
