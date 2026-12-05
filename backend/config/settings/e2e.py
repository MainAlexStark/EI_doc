"""Сквозные тесты Playwright (e2e/): отдельная SQLite-база, демо-данные, без внешних сервисов.

Запускается из e2e/serve.sh — не трогает local.sqlite3 разработчика.
"""

import os

from .local_sqlite import *  # noqa: F403
from .local_sqlite import BACKEND_DIR, REPO_DIR

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": os.environ.get("E2E_DB", str(BACKEND_DIR / "e2e.sqlite3")),
    }
}
# Собранный фронт берём прямо из frontend/dist (без копии в backend/frontend_dist,
# которая потом мешала бы pytest: test_returns_501_when_not_built).
FRONTEND_DIST_DIR = REPO_DIR / "frontend" / "dist"
STATICFILES_DIRS = [("frontend", FRONTEND_DIST_DIR)]
ASSISTANT_RUN_MODE = "sync"
NOTIFY_ASYNC = False
EXTERNAL_CACHE_ENABLED = False
GEOCODER = "off"
DADATA_API_KEY = ""
CAPTCHA_CLIENT_KEY = ""
CAPTCHA_SERVER_KEY = ""
TELEGRAM_BOT_TOKEN = ""
OPENROUTER_API_KEY = ""
AGENT_URL = ""
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
SMTP_HOST = ""
# Тесты много раз входят с одного адреса — анонимный лимит не должен мешать.
REST_FRAMEWORK = {**REST_FRAMEWORK, "DEFAULT_THROTTLE_CLASSES": ()}  # noqa: F405
