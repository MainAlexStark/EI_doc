"""Ошибки из браузера — в журнал сервера (а с SENTRY_DSN — и в мониторинг).

Фронт (src/errorReport.ts) ловит непойманные исключения и отклонённые промисы и шлёт
сюда коротким JSON через sendBeacon. Без авторизации: ошибка может случиться и на
экране входа, и с протухшим токеном. Сохраняем только то, что нужно для разбора, —
текст, стек, адрес страницы и браузер, всё с обрезкой; кто был пользователь,
не пишем.
"""

from __future__ import annotations

import logging

from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

log = logging.getLogger("frontend")


class ClientErrorSerializer(serializers.Serializer):
    message = serializers.CharField(max_length=2000, trim_whitespace=True)
    stack = serializers.CharField(max_length=8000, required=False, allow_blank=True, default="")
    url = serializers.CharField(max_length=500, required=False, allow_blank=True, default="")
    source = serializers.CharField(max_length=40, required=False, allow_blank=True, default="")

    def to_internal_value(self, data):
        # Обрезаем, а не отклоняем: длинный стек — тоже ошибка, которую хочется увидеть.
        if isinstance(data, dict):
            limits = {name: field.max_length for name, field in self.fields.items()}
            data = {k: (v[: limits[k]] if isinstance(v, str) and k in limits else v) for k, v in data.items()}
        return super().to_internal_value(data)


def _strip_query(url: str) -> str:
    # В query и hash бывают токены сброса пароля и поиск по ФИО — не пишем.
    return url.split("?", 1)[0].split("#", 1)[0]


class ClientErrorView(APIView):
    authentication_classes: list = []
    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "client_error"

    def post(self, request):
        ser = ClientErrorSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        d = ser.validated_data
        log.error(
            "Ошибка в браузере [%s]: %s\nстраница: %s\nбраузер: %s\n%s",
            d["source"] or "error",
            d["message"],
            _strip_query(d["url"]) or "?",
            request.META.get("HTTP_USER_AGENT", "")[:300],
            d["stack"],
        )
        return Response(status=204)
