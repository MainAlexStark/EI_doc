"""Счётчики воды: годно/негодно по режимам → проливы по правилам старых шаблонов → расчёт."""

from __future__ import annotations

from decimal import Decimal

import pytest
from django.test import SimpleTestCase, TestCase
from django.urls import reverse
from rest_framework.test import APIClient

from apps.catalog.models import SiType
from apps.core.models import Role, User
from apps.verification import measurements as service
from apps.verification import synth_meter
from apps.verification.calculators import water_meter as wm
from apps.verification.models import VerificationStatus
from apps.verification.tests import factories as f

LIMITS_RAW = {
    "q_min": "0.03", "q_transition_a": "0.15", "q_transition_b": "0.12",
    "q_nominal": "1.5", "q_max": "3",
    "error_below_transition": "5", "error_above_transition": "2",
}
LIMITS = wm.MeterLimits.from_dict(LIMITS_RAW)
ALL_PASS = {"min": True, "transition": True, "max": True}


def measurements(rows, layout):
    return [
        wm.Measurement(
            flow_rate=Decimal(r["flow_rate"]), seconds=r["seconds"], mode=mode,
            volume_standard=Decimal(r["volume_standard"]),
            reading_start=Decimal(r["reading_start"]), reading_end=Decimal(r["reading_end"]),
        )
        for r, mode in zip(rows, wm.LAYOUTS[layout])
    ]


class SynthMeterTests(SimpleTestCase):
    def test_all_pass_both_layouts(self):
        for layout in wm.LAYOUTS:
            for seed in range(30):
                rows = synth_meter.synthesize(layout, LIMITS, wm.CLASS_B, "229.083", ALL_PASS, seed=str(seed))
                verdict = wm.evaluate(measurements(rows, layout), LIMITS, wm.CLASS_B)
                assert verdict.suitable, (layout, seed, verdict.reasons)

    def test_ranges_match_old_xlsm_for_du15(self):
        for seed in range(50):
            for cls, q_min, q_tr in ((wm.CLASS_B, (30, 33), (125, 135)), (wm.CLASS_A, (60, 66), (155, 175))):
                rows = synth_meter.synthesize("extended9", LIMITS, cls, "0", ALL_PASS, seed=str(seed))
                q = [int(Decimal(r["flow_rate"]) * 1000) for r in rows]
                assert all(q_min[0] <= x <= q_min[1] for x in q[0:3]), q
                assert all(q_tr[0] <= x <= q_tr[1] for x in q[3:6]), q
                assert all(890 <= x <= 960 for x in q[6:9]), q
                # Показания идут цепочкой: начало следующего = конец предыдущего + промежуток.
                for prev, cur, gap in zip(rows, rows[1:], [(1, 3)] * 2 + [(4, 7)] * 3 + [(15, 18)] * 3):
                    step = (Decimal(cur["reading_start"]) - Decimal(prev["reading_end"])) * 1000
                    assert gap[0] <= step <= gap[1]

    def test_first_reading_is_the_meter_reading(self):
        rows = synth_meter.synthesize("compact3", LIMITS, wm.CLASS_B, "229,083", ALL_PASS)
        assert rows[0]["reading_start"] == "229.083"
        r = rows[0]
        assert Decimal(r["reading_end"]) - Decimal(r["reading_start"]) == wm.excel_roundup(
            Decimal(r["flow_rate"]) * 720 / 3600, 3)

    def test_fail_breaks_only_marked_mode(self):
        for seed in range(30):
            rows = synth_meter.synthesize(
                "extended9", LIMITS, wm.CLASS_B, "680.076",
                {"min": True, "transition": False, "max": True}, seed=str(seed),
            )
            verdict = wm.evaluate(measurements(rows, "extended9"), LIMITS, wm.CLASS_B)
            assert not verdict.suitable
            assert verdict.failed_rows == (4, 5, 6)

    def test_deterministic(self):
        a = synth_meter.synthesize("compact3", LIMITS, wm.CLASS_B, "1", {"max": False}, seed="x")
        b = synth_meter.synthesize("compact3", LIMITS, wm.CLASS_B, "1", {"max": False}, seed="x")
        assert a == b

    def test_bad_reading(self):
        with pytest.raises(synth_meter.SynthError):
            synth_meter.synthesize("compact3", LIMITS, wm.CLASS_B, "abc", ALL_PASS)


class MeterVerdictApiTests(TestCase):
    def setUp(self):
        self.family = f.make_family()
        self.family.calculator_key = "water_meter"
        self.family.save(update_fields=["calculator_key"])
        self.employee = f.make_employee()
        f.attest(self.employee, self.family)
        self.verification = f.make_verification(self.family, self.employee, day=6)
        SiType.objects.filter(pk=self.verification.instrument.si_type_id).update(limits=LIMITS_RAW)
        self.verification.instrument.si_type.refresh_from_db()
        self.client = APIClient()
        self.client.force_authenticate(User.objects.create_user("v@ei.test", "pw", role=Role.VERIFIER))

    def post(self, **over):
        data = {"layout": "compact3", "meter_class": "В", "initial_reading": "229,083",
                "verdicts": ALL_PASS, **over}
        return self.client.post(reverse("verification_measurements", args=[self.verification.pk]), data, format="json")

    def test_suitable_via_verdicts(self):
        r = self.post()
        assert r.status_code == 200, r.data
        assert r.data["suitable"] is True and r.data["status"] == VerificationStatus.READY
        self.verification.refresh_from_db()
        m = self.verification.measurements
        assert m["verdicts"] == ALL_PASS and m["initial_reading"] == "229,083"
        assert len(m["rows"]) == 3 and m["rows"][0]["reading_start"] == "229.083"
        assert self.verification.results["journal_note"].startswith("Поверен в диапазоне расхода (0,03-")

    def test_unsuitable_via_verdicts(self):
        r = self.post(layout="extended9", verdicts={"min": False, "transition": True, "max": True})
        assert r.status_code == 200, r.data
        assert r.data["suitable"] is False
        assert r.data["failed_rows"] == [1, 2, 3]
        assert all("δ" in reason for reason in r.data["reasons"])

    def test_resave_gives_same_numbers(self):
        self.post()
        self.verification.refresh_from_db()
        first = self.verification.measurements["rows"]
        self.post()
        self.verification.refresh_from_db()
        assert self.verification.measurements["rows"] == first

    def test_initial_reading_required(self):
        r = self.post(initial_reading="")
        assert r.status_code == 400
        assert "показания счётчика до поверки" in r.data["detail"]

    def test_manual_unsuitable_without_rows(self):
        r = self.post(verdicts={}, initial_reading="", manual_unsuitable=True,
                      manual_unsuitability_reason="Течь в месте присоединения")
        assert r.status_code == 200, r.data
        assert r.data["suitable"] is False

    def test_manual_rows_still_work(self):
        rows = synth_meter.synthesize("compact3", LIMITS, wm.CLASS_B, "10", ALL_PASS)
        r = self.client.post(reverse("verification_measurements", args=[self.verification.pk]),
                             {"layout": "compact3", "meter_class": "В", "rows": rows}, format="json")
        assert r.status_code == 200, r.data
        self.verification.refresh_from_db()
        assert self.verification.measurements["verdicts"] is None
