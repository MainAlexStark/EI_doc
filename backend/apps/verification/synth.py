"""Подстановка показаний по вердикту поверителя (годно/негодно).

Поверитель на объекте редко вносит каждое показание руками — в старых шаблонах
`.xlsm` величины разыгрывались ``RANDBETWEEN`` так, чтобы погрешность попадала
в допуск (см. docs/measurements.md). Этот модуль делает то же самое, но
детерминированно и под управлением вердикта:

* поверитель отмечает каждую поверяемую точку (режим) «соответствует» /
  «не соответствует»;
* ``synthesize`` подбирает показания, при которых характеристики точки
  попадают в допуск (годно) либо первая характеристика с допуском выходит за
  него (негодно).

Показания складываются в обычный формат ``calc.compute`` — дальше расчёт,
годность и протокол идут прежним путём, поэтому результат по-прежнему
выводится из чисел, а не из отдельной «галочки».

Подбор показаний — поиск кандидатов с проверкой движком (``calc.compute`` на
одном режиме), а не аналитическое обращение формул: формулы пишет ассистент, и
обращать произвольное выражение не нужно. Кандидаты покрывают типичные
характеристики поверки — отклонение от заданного значения, вариацию, размах,
наибольшее отклонение.
"""

from __future__ import annotations

import random
from decimal import ROUND_HALF_UP, Decimal

from apps.equipment import calc, expr

SEED = "verdict"
MAX_DECIMALS = 6
# Во сколько раз превысить допуск, чтобы точка вышла за него.
BREAK_FACTORS = (Decimal("1.5"), Decimal("2"), Decimal("3"), Decimal("5"), Decimal("8"))


class SynthError(ValueError):
    """Не удалось подобрать показания — сообщение для человека."""


def _q(value, decimals: int = MAX_DECIMALS) -> str:
    """Число для показания: до 6 знаков, без хвостовых нулей, без «-0»."""
    q = Decimal(1).scaleb(-decimals)
    v = Decimal(value).quantize(q, rounding=ROUND_HALF_UP)
    s = format(v, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s if s not in ("-0", "") else "0"


def _mode(plan: dict, key: str) -> dict:
    return next(m for m in plan["modes"] if m["key"] == key)


def _mode_env(plan: dict, mode: dict) -> dict:
    return {"setpoint": Decimal(mode["setpoint"]), **{k: Decimal(v) for k, v in mode["params"].items()}}


def uses_display(plan: dict) -> bool:
    return any("display" in expr.names(c["expr"]) for c in plan["characteristics"])


def _compute_mode(plan: dict, mode_key: str, readings: dict, display: str = ""):
    """Прогнать один режим движком; None — формулы не считаются на этих показаниях."""
    sub = {**plan, "modes": [_mode(plan, mode_key)]}
    measurements = {mode_key: {"display": display, "readings": readings}}
    try:
        return calc.compute(sub, measurements)
    except (calc.Incomplete, calc.PlanError, expr.ExprError):
        return None


def _mode_passes(plan: dict, mode_key: str, readings: dict, display: str = "") -> bool:
    result = _compute_mode(plan, mode_key, readings, display)
    return result is not None and result["suitable"]


def _char_fails(plan: dict, mode_key: str, readings: dict, char_key: str, display: str = "") -> bool:
    result = _compute_mode(plan, mode_key, readings, display)
    if result is None:
        return False
    for m in result["modes"]:
        return any(r["passed"] is False for r in m["characteristics"] if r["key"] == char_key)
    return False


def _safe_scale(plan: dict, mode: dict, s: Decimal) -> Decimal:
    """Небольшое отклонение, при котором все характеристики заведомо в допуске."""
    env = _mode_env(plan, mode)
    mags = []
    for c in plan["characteristics"]:
        if c["tolerance"]["kind"] == "none":
            continue
        try:
            tol = calc.tolerance_values(c["tolerance"], env)
        except expr.ExprError:
            continue
        if tol["kind"] == "abs":
            mags.append(abs(Decimal(tol["limit"])))
        elif tol["kind"] == "range":
            lo, hi = Decimal(tol["min"]), Decimal(tol["max"])
            mags.append(max(abs(lo), abs(hi), (hi - lo) / 2))
    if not mags:
        return max(abs(s) * Decimal("0.01"), Decimal("0.001"))
    scale = min(mags) / Decimal(3)
    return max(scale, Decimal("0.0005"))


def _candidates(plan: dict, mode: dict, s: Decimal, mag: Decimal):
    """Наборы показаний с одним и тем же сдвигом mag: каждая точка в обе стороны,
    все точки в одну сторону, точки вразнобой."""
    points = plan["points"]
    repeats = plan["repeats"]

    def build(deltas: dict[str, Decimal]) -> dict:
        return {p["key"]: [_q(s + deltas.get(p["key"], Decimal(0)))] * repeats for p in points}

    keys = [p["key"] for p in points]
    for k in keys:
        yield build({k: mag})
        yield build({k: -mag})
    yield build({k: mag for k in keys})
    yield build({k: -mag for k in keys})
    yield build({k: (mag if i % 2 == 0 else -mag) for i, k in enumerate(keys)})
    yield build({k: (-mag if i % 2 == 0 else mag) for i, k in enumerate(keys)})


def _passing(plan: dict, mode: dict, s: Decimal, seed: str) -> dict:
    """Показания, при которых точка годна: небольшие разбросы вокруг заданного значения."""
    repeats = plan["repeats"]
    points = plan["points"]
    scale = _safe_scale(plan, mode, s)
    display = _q(s) if uses_display(plan) else ""
    rng = random.Random(f"{seed}:{mode['key']}")
    for attempt in range(24):
        cur = scale / (Decimal(2) ** (attempt // 4))
        readings = {
            p["key"]: [
                _q(s + Decimal(str(round(rng.uniform(-float(cur), float(cur)), 9))))
                for _ in range(repeats)
            ]
            for p in points
        }
        if _mode_passes(plan, mode["key"], readings, display):
            return readings
    return {p["key"]: [_q(s) for _ in range(repeats)] for p in points}


def _target_break_base(target: dict, env: dict) -> Decimal:
    tol = calc.tolerance_values(target["tolerance"], env)
    if tol["kind"] == "abs":
        base = abs(Decimal(tol["limit"]))
    elif tol["kind"] == "range":
        lo, hi = Decimal(tol["min"]), Decimal(tol["max"])
        base = max(abs(lo), abs(hi))
    else:
        base = Decimal("0.01")
    return base if base > 0 else Decimal("0.01")


def _failing(plan: dict, mode: dict, s: Decimal) -> tuple[dict, str]:
    """Показания, при которых первая характеристика с допуском выходит за него."""
    target = next((c for c in plan["characteristics"] if c["tolerance"]["kind"] != "none"), None)
    if target is None:
        return {p["key"]: [_q(s) for _ in range(plan["repeats"])] for p in plan["points"]}, ""

    env = _mode_env(plan, mode)
    base = _target_break_base(target, env)
    target_uses_display = "display" in expr.names(target["expr"])
    nominal_display = _q(s)

    for factor in BREAK_FACTORS:
        mag = base * factor
        displays = [nominal_display]
        if target_uses_display:
            displays = [nominal_display, _q(s + mag), _q(s - mag)]
        for readings in _candidates(plan, mode, s, mag):
            for display in displays:
                if _char_fails(plan, mode["key"], readings, target["key"], display):
                    return readings, display

    fallback = {p["key"]: [_q(s + base * 3) for _ in range(plan["repeats"])] for p in plan["points"]}
    return fallback, nominal_display


def synthesize(plan: dict, verdicts: dict, *, seed: str = SEED) -> dict:
    """Подобрать показания под вердикты.

    verdicts: {ключ_режима: bool} — True = годно (все характеристики в допуске),
    False = негодно (первая характеристика с допуском за пределами). Режимы, для
    которых вердикт не указан, считаются годными. Возвращает измерения в формате
    ``calc.compute``: {режим: {display, readings}}.
    """
    verdicts = verdicts if isinstance(verdicts, dict) else {}
    out = {}
    for mode in plan["modes"]:
        s = Decimal(mode["setpoint"])
        if verdicts.get(mode["key"], True):
            display = _q(s) if uses_display(plan) else ""
            readings = _passing(plan, mode, s, seed)
        else:
            readings, display = _failing(plan, mode, s)
        out[mode["key"]] = {"display": display, "readings": readings}
    return out
