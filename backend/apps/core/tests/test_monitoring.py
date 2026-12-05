"""Мониторинг ошибок: приём ошибок браузера и включение Sentry по SENTRY_DSN."""

from __future__ import annotations

from unittest import mock

from django.core.cache import cache
from django.test import TestCase

from config.monitoring import init_sentry

URL = "/api/core/client-errors/"


class ClientErrorTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_logged_without_auth_and_query_stripped(self):
        with self.assertLogs("frontend", level="ERROR") as logs:
            resp = self.client.post(URL, {
                "message": "TypeError: x is undefined",
                "stack": "at Journal (Journal.tsx:10)",
                "url": "https://ei-doc.test/reset?token=secret#journal",
                "source": "error",
            }, content_type="application/json")
        self.assertEqual(resp.status_code, 204)
        text = "\n".join(logs.output)
        self.assertIn("TypeError: x is undefined", text)
        self.assertIn("Journal.tsx:10", text)
        self.assertIn("https://ei-doc.test/reset", text)
        self.assertNotIn("secret", text)

    def test_long_stack_truncated_not_rejected(self):
        with self.assertLogs("frontend", level="ERROR") as logs:
            resp = self.client.post(URL, {"message": "boom", "stack": "s" * 20000},
                                    content_type="application/json")
        self.assertEqual(resp.status_code, 204)
        self.assertLess(len("\n".join(logs.output)), 10000)

    def test_empty_message_rejected(self):
        resp = self.client.post(URL, {"message": ""}, content_type="application/json")
        self.assertEqual(resp.status_code, 400)

    def test_throttled(self):
        rates = {"client_error": "2/hour"}
        with mock.patch("rest_framework.throttling.ScopedRateThrottle.THROTTLE_RATES", rates), \
                self.assertLogs("frontend", level="ERROR"):
            codes = [self.client.post(URL, {"message": "boom"}, content_type="application/json").status_code
                     for _ in range(3)]
        self.assertEqual(codes, [204, 204, 429])


class SentryInitTests(TestCase):
    def _env(self, **values):
        class Env:
            def __call__(self, key, default=""):
                return values.get(key, default)

            def float(self, key, default=0.0):
                return float(values.get(key, default))

        return Env()

    def test_off_without_dsn(self):
        with mock.patch("sentry_sdk.init") as init:
            self.assertFalse(init_sentry(self._env()))
        init.assert_not_called()

    def test_on_with_dsn_and_no_pii(self):
        with mock.patch("sentry_sdk.init") as init:
            self.assertTrue(init_sentry(self._env(SENTRY_DSN="https://k@glitchtip.example/1", GIT_SHA="abc")))
        kwargs = init.call_args.kwargs
        self.assertEqual(kwargs["dsn"], "https://k@glitchtip.example/1")
        self.assertEqual(kwargs["release"], "abc")
        self.assertFalse(kwargs["send_default_pii"])
        self.assertEqual(kwargs["max_request_body_size"], "never")
        self.assertEqual(kwargs["traces_sample_rate"], 0.0)


