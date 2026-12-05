"""Тесты на PostgreSQL — то же, что config.settings.test, но с настоящей базой.

SQLite не проверяет select_for_update и частичные уникальные индексы, а
нумерация протоколов держится именно на них. CI гоняет набор здесь; локально:

    DJANGO_SETTINGS_MODULE=config.settings.test_pg pytest

База берётся из DB_* (DB_HOST по умолчанию localhost), pytest-django сам
создаёт и удаляет test_<DB_NAME>.
"""

from .test import *  # noqa: F403
from .base import DATABASES as _BASE_DATABASES

DATABASES = {"default": {**_BASE_DATABASES["default"], "CONN_MAX_AGE": 0}}
