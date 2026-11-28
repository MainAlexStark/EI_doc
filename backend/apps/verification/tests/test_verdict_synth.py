"""Подстановка показаний по вердикту: годно/негодно по точкам → показания, расчёт, протокол."""

from __future__ import annotations

import copy
from decimal import Decimal

from django.urls import reverse
from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import Role, User
from apps.equipment import calc
from apps.verification import synth, templates
from apps.verification.tests import factories as f

MANOMETER = {
    "si_kind": "Манометры показывающие",
    "method": "МИ 2124-90",
    "quantity": "давление", "unit": "МПа",
    "params": [
        {"key": "upper", "label": "Верхний предел", "unit": "МПа", "from_type": "upper", "sample": "1.6"},
        {"key": "cls", "label": "Класс точности", "from_type": "accuracy_class", "sample": "1.5"},
    ],
    "operations": [
        {"key": "visual", "label": "Внешний осмотр", "source": "МИ 2124-90, п. 5.1"},
        {"key": "testing", "label": "Опробование", "source": "МИ 2124-90, п. 5.2"},
    ],
    "points": [{"key": "up", "label": "Прямой ход"}, {"key": "down", "label": "Обратный ход"}],
    "repeats": 1,
    "modes": [
        {"key": "p0", "setpoint": "0", "label": "{setpoint} {unit}"},
        {"key": "p50", "setpoint": "upper * 0.5", "label": "{setpoint} {unit}"},
        {"key": "p100", "setpoint": "upper", "label": "{setpoint} {unit}"},
    ],
    "characteristics": [
        {"key": "err_up", "label": "Основная погрешность, прямой ход", "expr": 'mean(point("up")) - setpoint',
         "text": "Δ = Pи − Pэ", "decimals": 3,
         "tolerance": {"kind": "abs", "limit": "cls / 100 * upper"}, "source": "МИ 2124-90, п. 5.3"},
        {"key": "err_down", "label": "Основная погрешность, обратный ход", "expr": 'mean(point("down")) - setpoint',
         "text": "Δ = Pи − Pэ", "decimals": 3,
         "tolerance": {"kind": "abs", "limit": "cls / 100 * upper"}, "source": "МИ 2124-90, п. 5.3"},
        {"key": "variation", "label": "Вариация показаний", "expr": 'abs(mean(point("up")) - mean(point("down")))',
         "text": "|Pпр − Pобр|", "decimals": 3,
         "tolerance": {"kind": "abs", "limit": "cls / 100 * upper"}, "source": "МИ 2124-90, п. 5.4"},
    ],
}


class SynthTests(TestCase):
    def setUp(self):
        raw = templates.clean_template(copy.deepcopy(MANOMETER))
        # resolve() добавляет то, чего ожидает calc.compute: параметры режима и groups точек.
        self.plan = templates.resolve(raw, {"upper": Decimal("1.6"), "cls": Decimal("1.5")})

    def test_all_pass(self):
        measurements = synth.synthesize(self.plan, {"p0": True, "p50": True, "p100": True})
        result = calc.compute(self.plan, measurements)
        assert result["suitable"] is True
        assert all(m["passed"] for m in result["modes"])

    def test_one_fail_breaks_primary_characteristic(self):
        measurements = synth.synthesize(self.plan, {"p0": True, "p50": False, "p100": True})
        result = calc.compute(self.plan, measurements)
        assert result["suitable"] is False
        p50 = next(m for m in result["modes"] if m["key"] == "p50")
        assert p50["passed"] is False
        err_up = next(r for r in p50["characteristics"] if r["key"] == "err_up")
        assert err_up["passed"] is False
        # Показания близки к заданному значению 0,8 (не «мусор»).
        up = Decimal(measurements["p50"]["readings"]["up"][0])
        assert abs(up - Decimal("0.8")) < Decimal("0.2")

    def test_deterministic(self):
        a = synth.synthesize(self.plan, {"p0": True, "p50": False, "p100": True})
        b = synth.synthesize(self.plan, {"p0": True, "p50": False, "p100": True})
        assert a == b


class VerdictApiTests(TestCase):
    def setUp(self):
        self.family = f.make_family(code="manometers", name="Манометры")
        self.employee = f.make_employee()
        f.attest(self.employee, self.family)
        self.si_type = f.make_si_type(self.family, registry_number="39153-08", name="ДМ",
                                      limits={"upper": 1.6, "accuracy_class": 1.5})
        self.verification = f.make_verification(self.family, self.employee, day=6, si_type=self.si_type)
        self.verifier = User.objects.create_user("v@ei.test", "pw", role=Role.VERIFIER)
        self.template = templates.save_template(
            self.verifier, {"title": "Манометры — МИ 2124-90", "family": self.family.pk,
                            "plan": copy.deepcopy(MANOMETER)}, sources=["МИ 2124-90"],
        )
        self.client = APIClient()
        self.client.force_authenticate(self.verifier)

    def post(self, **over):
        data = {"operations": {"visual": True, "testing": True},
                "verdicts": {"p0": True, "p50": True, "p100": True}, **over}
        return self.client.post(reverse("verification_measurements", args=[self.verification.pk]), data, format="json")

    def test_suitable_via_verdicts(self):
        r = self.post()
        assert r.status_code == 200, r.data
        assert r.data["suitable"] is True and r.data["status"] == "ready"
        self.verification.refresh_from_db()
        assert self.verification.measurements["engine"] == "template"
        assert self.verification.measurements["verdicts"] == {"p0": True, "p50": True, "p100": True}
        assert self.verification.measurements["readings"]  # показания подставлены

    def test_unsuitable_via_verdicts(self):
        r = self.post(verdicts={"p0": True, "p50": False, "p100": True})
        assert r.status_code == 200, r.data
        assert r.data["suitable"] is False
        assert any("Основная погрешность" in reason for reason in r.data["reasons"])

    def test_form_info_has_grid_and_saved_verdicts(self):
        self.post(verdicts={"p0": True, "p50": False, "p100": True})
        r = self.client.get(reverse("verification_template_for", args=[self.verification.pk]))
        assert r.status_code == 200, r.data
        assert len(r.data["grid"]) == 3
        p50 = next(g for g in r.data["grid"] if g["key"] == "p50")
        assert p50["characteristics"][0]["tolerance"] == "±0,024"
        assert r.data["saved"]["verdicts"] == {"p0": True, "p50": False, "p100": True}
