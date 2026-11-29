"""Подстановка проливов счётчика воды по вердикту поверителя (годно/негодно).

То же, что ``apps.verification.synth`` для поверки по шаблону, но для своего
калькулятора счётчиков (``calculators.water_meter``). Поверитель вносит только
показания счётчика до поверки и отмечает каждый режим (Qнаим, Qперех, Qнаиб)
«годно» / «негодно» — расход, показания и объём по эталону подбираются здесь.

Правила взяты из рабочих шаблонов ``.xlsm`` (лист «Протокол», строки 53…61),
чтобы протокол выглядел так же, как раньше:

==========  ==========================  =========================  ==============
режим       расход Q, м³/ч              показания в начале         Vэтал − Vсчет
==========  ==========================  =========================  ==============
Qнаим       В: 0,030…0,033 · А: 0,060…  конец пред. + 0,001…0,003  −0,0002…+0,0003
Qперех      В: 0,125…0,135 · А: 0,155…  конец пред. + 0,004…0,007  −0,0002…+0,0002
Qнаиб       0,890…0,960                 конец пред. + 0,015…0,018  −0,0005…+0,0005
==========  ==========================  =========================  ==============

    Vсчет           = ROUNDUP(Q × t / 3600, 3)
    показания конца = показания начала + Vсчет

Диапазоны в шаблоне заданы числами для Ду15 (Qнаим 0,03, Qперех 0,12/0,15,
Qном 1,5). Здесь они пересчитаны в доли характеристик типа — для Ду15 это
ровно те же числа, для других типов — те же пропорции.

«Негодно» — объём по эталону подбирается так, чтобы погрешность вышла за
предел в 1,3…2,5 раза. Годность по-прежнему выводит калькулятор из чисел —
этот модуль только подбирает числа под вердикт и проверяет себя тем же
``water_meter``.

Розыгрыш детерминирован семенем (поверка): повторное сохранение с теми же
отметками даёт те же числа.
"""

from __future__ import annotations

import math
import random
from decimal import ROUND_HALF_UP, Decimal

from apps.verification.calculators import water_meter as wm

THOUSANDTH = Decimal("0.001")
TEN_THOUSANDTH = Decimal("0.0001")

# Доли характеристики типа, в которых разыгрывается расход (Ду15 → числа шаблона).
FLOW_SHARE = {
    (wm.MODE_MIN, wm.CLASS_B): (Decimal("1.00"), Decimal("1.10")),        # 0,030…0,033 от Qнаим
    (wm.MODE_MIN, wm.CLASS_A): (Decimal("1.00"), Decimal("1.10")),        # 0,060…0,066 от 2×Qнаим
    (wm.MODE_TRANSITION, wm.CLASS_B): (Decimal("1.04"), Decimal("1.125")),  # 0,125…0,135 от 0,12
    (wm.MODE_TRANSITION, wm.CLASS_A): (Decimal("1.033"), Decimal("1.167")),  # 0,155…0,175 от 0,15
    (wm.MODE_MAX, wm.CLASS_B): (Decimal("0.5934"), Decimal("0.64")),      # 0,890…0,960 от Qном 1,5
    (wm.MODE_MAX, wm.CLASS_A): (Decimal("0.5934"), Decimal("0.64")),
}

# Промежуток между концом пролива и началом следующего, тысячные м³.
GAP = {wm.MODE_MIN: (1, 3), wm.MODE_TRANSITION: (4, 7), wm.MODE_MAX: (15, 18)}

# Разница Vэтал − Vсчет при «годно», десятитысячные м³.
PASS_DELTA = {wm.MODE_MIN: (-2, 3), wm.MODE_TRANSITION: (-2, 2), wm.MODE_MAX: (-5, 5)}

# Во сколько раз погрешность превышает предел при «негодно».
FAIL_FACTOR = (1.3, 2.5)


class SynthError(ValueError):
    """Не удалось подобрать проливы — сообщение для человека."""


def _between(rng: random.Random, lo: int, hi: int) -> int:
    """RANDBETWEEN: целое от lo до hi включительно."""
    return rng.randint(lo, hi)


def _flow_rate(rng: random.Random, mode: str, limits: wm.MeterLimits, meter_class: str) -> Decimal:
    if mode == wm.MODE_MIN:
        base = limits.range_start(meter_class)
    elif mode == wm.MODE_TRANSITION:
        base = limits.transition(meter_class)
    else:
        base = limits.q_nominal
    lo_share, hi_share = FLOW_SHARE[(mode, meter_class)]
    lo = math.ceil(base * lo_share * 1000 - Decimal("0.000001"))
    hi = math.floor(base * hi_share * 1000 + Decimal("0.000001"))
    if mode == wm.MODE_MAX:
        # Наибольший расход пролива не выше Qнаиб типа и не ниже переходного.
        hi = min(hi, int(limits.q_max * 1000))
        lo = max(lo, int(limits.transition(meter_class) * 1000) + 1)
    if hi < lo:
        hi = lo
    return Decimal(_between(rng, lo, hi)) * THOUSANDTH


def _measurement(row: dict, mode: str) -> wm.Measurement:
    return wm.Measurement(
        flow_rate=Decimal(row["flow_rate"]), seconds=row["seconds"], mode=mode,
        volume_standard=Decimal(row["volume_standard"]),
        reading_start=Decimal(row["reading_start"]), reading_end=Decimal(row["reading_end"]),
    )


def _passing_standard(rng, mode, volume_meter, flow_rate, seconds, limits, meter_class) -> Decimal:
    lo, hi = PASS_DELTA[mode]
    for _ in range(40):
        standard = volume_meter + Decimal(_between(rng, lo, hi)) * TEN_THOUSANDTH
        if standard <= 0:
            continue
        m = wm.Measurement(flow_rate=flow_rate, seconds=seconds, volume_meter=volume_meter,
                           volume_standard=standard)
        if m.is_within_limits(limits, meter_class):
            return standard
    return volume_meter  # δ = 0 — заведомо в допуске


def _failing_standard(rng, volume_meter, flow_rate, seconds, limits, meter_class) -> Decimal:
    limit = limits.error_limit(flow_rate, meter_class)
    for attempt in range(40):
        factor = Decimal(str(round(rng.uniform(*FAIL_FACTOR) + attempt * 0.25, 2)))
        sign = 1 if rng.random() < 0.5 else -1
        delta_pct = limit * factor * sign
        # δ = (Vсчет − Vэтал) / Vэтал × 100  →  Vэтал = Vсчет / (1 + δ/100)
        standard = (volume_meter / (1 + delta_pct / 100)).quantize(TEN_THOUSANDTH, rounding=ROUND_HALF_UP)
        if standard <= 0:
            continue
        m = wm.Measurement(flow_rate=flow_rate, seconds=seconds, volume_meter=volume_meter,
                           volume_standard=standard)
        if not m.is_within_limits(limits, meter_class):
            return standard
    raise SynthError("Не удалось подобрать проливы с выходом за допуск — внесите проливы вручную")


def synthesize(
    layout: str,
    limits: wm.MeterLimits,
    meter_class: str,
    initial_reading,
    verdicts: dict,
    *,
    seed: str = "meter",
) -> list[dict]:
    """Строки измерений под вердикты — в формате входа ``measurements.build_rows``.

    verdicts: {режим: bool} — режимы ``water_meter.MODES`` (min, transition, max).
    Вердикт режима действует на все его проливы (в полной раскладке их три).
    Режим без отметки считается годным.
    """
    if layout not in wm.LAYOUTS:
        raise SynthError(f"Неизвестная раскладка протокола {layout!r}")
    try:
        reading = Decimal(str(initial_reading).replace(",", ".").strip())
    except Exception as exc:  # noqa: BLE001 — любое «не число» одинаково для человека
        raise SynthError(f"Показания счётчика до поверки — не число: {initial_reading!r}") from exc
    if reading < 0:
        raise SynthError("Показания счётчика до поверки не могут быть отрицательными")

    verdicts = verdicts if isinstance(verdicts, dict) else {}
    rng = random.Random(seed)
    rows: list[dict] = []
    previous_end: Decimal | None = None

    for mode in wm.LAYOUTS[layout]:
        seconds = wm.MODES[mode]["seconds"]
        flow_rate = _flow_rate(rng, mode, limits, meter_class)
        if previous_end is None:
            start = reading
        else:
            start = previous_end + Decimal(_between(rng, *GAP[mode])) * THOUSANDTH
        volume_meter = wm.excel_roundup(flow_rate * seconds / Decimal(3600), 3)
        end = start + volume_meter

        if verdicts.get(mode, True):
            standard = _passing_standard(rng, mode, volume_meter, flow_rate, seconds, limits, meter_class)
        else:
            standard = _failing_standard(rng, volume_meter, flow_rate, seconds, limits, meter_class)

        row = {
            "seconds": seconds,
            "flow_rate": f"{flow_rate:f}",
            "volume_standard": f"{standard:f}",
            "reading_start": f"{start:f}",
            "reading_end": f"{end:f}",
        }
        # Самопроверка тем же калькулятором: вердикт пролива совпадает с отметкой.
        if _measurement(row, mode).is_within_limits(limits, meter_class) != bool(verdicts.get(mode, True)):
            raise SynthError(f"Не удалось подобрать пролив {len(rows) + 1} под отметку — внесите проливы вручную")
        rows.append(row)
        previous_end = end

    return rows
