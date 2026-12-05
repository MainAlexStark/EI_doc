"""Мониторинг ошибок: Sentry-совместимый приёмник (Sentry, GlitchTip, Bugsink).

Выключено, пока не задан SENTRY_DSN — тогда ни пакет не импортируется, ни сеть не
трогается. Включается одной переменной в .env, ловит:

- непойманные исключения Django и Celery;
- любые записи уровня ERROR в журнале (в том числе «Необработанная ошибка API [код]»
  из apps.core.exceptions — код из ответа пользователю виден и в событии);
- ошибки браузера: фронт шлёт их на /api/core/client-errors/, сервер пишет в журнал
  логгером ``frontend`` (apps.core.client_errors).

Персональные данные (152-ФЗ) наружу не уходят: ни пользователь, ни IP, ни cookies,
ни тело запроса — только трассировка, адрес и код.
"""

from __future__ import annotations


def init_sentry(env) -> bool:
    dsn = env("SENTRY_DSN", default="")
    if not dsn:
        return False

    import sentry_sdk
    from sentry_sdk.integrations.celery import CeleryIntegration
    from sentry_sdk.integrations.django import DjangoIntegration

    sentry_sdk.init(
        dsn=dsn,
        environment=env("SENTRY_ENVIRONMENT", default="production"),
        release=env("SENTRY_RELEASE", default="") or env("GIT_SHA", default="") or None,
        integrations=[DjangoIntegration(), CeleryIntegration()],
        # Производительность по умолчанию не пишем — только ошибки.
        traces_sample_rate=env.float("SENTRY_TRACES_SAMPLE_RATE", default=0.0),
        send_default_pii=False,
        max_request_body_size="never",
    )
    return True
