#!/usr/bin/env bash
# Поднимает Django со свежей демо-базой и собранным фронтом — для Playwright (playwright.config.ts).
#   PYTHON — интерпретатор с backend/requirements-dev.txt (по умолчанию python)
#   PORT   — порт (по умолчанию 8000)
set -euo pipefail
cd "$(dirname "$0")/../backend"

PY="${PYTHON:-python}"
export DJANGO_SETTINGS_MODULE=config.settings.e2e
export SECRET_KEY="${SECRET_KEY:-e2e-not-secret-e2e-not-secret-e2e-not-secret}"
export DB_NAME="${DB_NAME:-unused}" DB_USER="${DB_USER:-unused}" DB_PASSWORD="${DB_PASSWORD:-unused}"
export DEBUG=True ALLOWED_HOSTS='*' CSRF_TRUSTED_ORIGINS="http://127.0.0.1:${PORT:-8000}"
export E2E_DB="${E2E_DB:-$PWD/e2e.sqlite3}"

# Фронт — тот же бандл, что уходит в образ; config.settings.e2e берёт его из frontend/dist.
if [ ! -f ../frontend/dist/index.html ]; then
  (cd ../frontend && npm run build)
fi

rm -f "$E2E_DB"
"$PY" manage.py migrate --noinput -v0
"$PY" manage.py seed_catalog >/dev/null
"$PY" manage.py seed_demo >/dev/null
"$PY" manage.py seed_showcase >/dev/null

exec "$PY" manage.py runserver "127.0.0.1:${PORT:-8000}" --noreload
