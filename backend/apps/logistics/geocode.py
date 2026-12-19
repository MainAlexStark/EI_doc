"""Координаты адреса — чтобы поставить точку на карте командировки.

Главный источник координат — не этот модуль, а телефон поверителя («Я здесь»
на форме адреса) и подсказка DaData, из которой адрес выбран: оба дают точку
сразу. Сюда попадают адреса, набранные текстом (план накануне, список строками).

Порядок: DaData (если есть ключ — тот же, что у формы заявки), 2ГИС (если есть
``DGIS_API_KEY`` — тот же, что у маршрута дня), затем Nominatim (OpenStreetMap,
без ключа, не чаще запроса в секунду).

Точность — до дома, иначе точки нет. Раньше принимался любой ответ: координаты
улицы или центра села (сотни метров — километры мимо) и одноимённые деревни
в других областях. Теперь каждый источник отдаёт точку, только если нашёл сам
дом в нужном населённом пункте нужной области; иначе адрес остаётся без точки,
и её поставит телефон, когда до него доедут.

``GEOCODER``: ``auto`` (по умолчанию) | ``dadata`` | ``2gis`` | ``nominatim`` | ``off``.
"""

from __future__ import annotations

import logging
import re

import requests
from django.conf import settings

from apps.core import cache

from apps.hub.address import AddressSuggestUnavailable, DaDataClient

logger = logging.getLogger(__name__)

NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
DGIS_GEOCODE_URL = "https://catalog.api.2gis.com/3.0/items/geocode"
#: Меняется вместе с правилами точности — чтобы не доставать из кэша старые неточные точки.
CACHE_VERSION = "v2"
USER_AGENT = "EI_doc/1.0 (trip planner; eicounters.ru)"

Point = tuple[float, float]


def mode() -> str:
    return getattr(settings, "GEOCODER", "auto")


def is_enabled() -> bool:
    return mode() != "off"


def _region() -> str:
    return getattr(settings, "GEOCODER_REGION", "Кировская область")


def _norm(text: str) -> str:
    return " ".join(str(text or "").split()).casefold().replace("ё", "е")


def _region_stem() -> str:
    """«Кировская область» → «кировская»: так область узнаётся в любом ответе."""
    words = _norm(_region()).split()
    return words[0] if words else ""


def _in_region(*names: str) -> bool:
    stem = _region_stem()
    return not stem or any(stem in _norm(name) for name in names)


#: Кандидаты дальше друг от друга — это разные дома, а не один и тот же: какой нужен, не знаем.
AMBIGUOUS_SPREAD_KM = 0.5


def _pick(candidates: list[tuple[Point, str]], address: str) -> Point | None:
    """Один дом из нескольких подходящих — или None, если они в разных местах.

    В городской округ входят бывшие посёлки со своими улицами: «Киров, улица Горького, 4»
    есть и в центре, и в Лянгасово (17 км). Такой посёлок приходит частью адреса (suburb).
    Назван в адресе — берём его, иначе — дом без такой части; остались разные места — точки нет.
    """
    from apps.logistics.matrix import haversine_km

    if not candidates:
        return None
    text = _norm(address)
    named = [c for c in candidates if c[1] and _norm(c[1]) in text]
    plain = [c for c in candidates if not c[1]]
    chosen = named or plain or candidates
    first = chosen[0][0]
    if any(haversine_km(first, point) > AMBIGUOUS_SPREAD_KM for point, _ in chosen[1:]):
        return None
    return first


def _dadata(address: str, hint: str = "") -> Point | None:
    """Точка из подсказки DaData — только если она до дома (qc_geo 0/1, см. hub.address)."""
    client = DaDataClient(timeout=4.0)
    if not client.is_configured:
        return None
    place, _ = split_address(address)
    query = address if place or not hint else f"{hint}, {address}"
    try:
        found = client.suggest(query, limit=1)
    except AddressSuggestUnavailable as exc:
        logger.info("geocode: DaData недоступна: %s", exc)
        return None
    for item in found:
        if item.latitude is not None and item.longitude is not None:
            return item.latitude, item.longitude
    return None


def _dgis(address: str, hint: str = "") -> Point | None:
    """Точка от 2ГИС — только здание, в том же населённом пункте и в той же области."""
    key = getattr(settings, "DGIS_API_KEY", "")
    place, rest = split_address(address, hint)
    if not key or not place or not rest:
        return None
    try:
        response = requests.get(
            DGIS_GEOCODE_URL,
            params={
                "q": ", ".join(filter(None, [_region(), place, rest])),
                "type": "building",
                "fields": "items.point,items.adm_div,items.full_address_name",
                "key": key,
            },
            timeout=5.0,
        )
        response.raise_for_status()
        found = (response.json() or {}).get("result") or {}
    except (requests.RequestException, ValueError, AttributeError) as exc:
        logger.info("geocode: 2ГИС недоступен: %s", exc)
        return None
    wanted = _norm(place)
    candidates: list[tuple[Point, str]] = []
    for item in found.get("items") or []:
        if not isinstance(item, dict) or item.get("type") != "building":
            continue
        divisions = [d for d in item.get("adm_div") or [] if isinstance(d, dict)]
        regions = [d.get("name", "") for d in divisions if d.get("type") == "region"]
        places = [_norm(d.get("name", "")) for d in divisions if d.get("type") in ("city", "settlement")]
        if not regions or not _in_region(*regions) or wanted not in places:
            continue
        part = next((d.get("name", "") for d in divisions if d.get("type") == "living_area"), "")
        point = item.get("point") or {}
        try:
            candidates.append(((float(point["lat"]), float(point["lon"])), part))
        except (KeyError, TypeError, ValueError):
            continue
    return _pick(candidates, address)


_APARTMENT = re.compile(r",?\s*\b(кв|квартира|оф|офис|пом|помещение|ком|комната)\.?\s*№?\s*[\w/-]+\s*$", re.IGNORECASE)
_PLACE_PREFIX = re.compile(
    r"^(г|гор|город|д|дер|деревня|с|село|п|пос|поселок|посёлок|пгт|рп|ст|станция|слобода|сл)\.?\s+", re.IGNORECASE
)
_STREET_START = re.compile(
    r"^(ул|улица|пер|переулок|пр|пр-кт|просп|проспект|проезд|пр-д|б-р|бульвар|наб|набережная|ш|шоссе|тракт|пл|площадь|мкр|микрорайон)\b",
    re.IGNORECASE,
)
_REGION_PART = re.compile(r"(область|обл\.?|край|республика|респ\.?|район|р-н)\b", re.IGNORECASE)
_HOUSE_PREFIX = re.compile(r"^(д|дом)\.?\s*(?=\d)", re.IGNORECASE)


def split_address(address: str, hint: str = "") -> tuple[str, str]:
    """Адрес → (населённый пункт, остальное без квартиры). Пункт пуст — не разобрали.

    Понимает и запись подсказки («г Слободской, ул Советская, д 10, кв 5»), и то,
    как пишут от руки («Слободской, Советская 10-5» разберёт только до дома).
    Если адрес начинается сразу с улицы, пунктом считается ``hint`` — куда едет командировка.
    """
    text = _APARTMENT.sub("", " ".join(address.split()))
    parts = [part.strip() for part in text.split(",") if part.strip()]
    parts = [part for part in parts if not _REGION_PART.search(part)]
    if not parts:
        return "", ""
    if _STREET_START.match(parts[0]):
        place = _PLACE_PREFIX.sub("", hint.strip()) if hint and not _REGION_PART.search(hint) else ""
        rest = parts
    else:
        place, rest = _PLACE_PREFIX.sub("", parts[0]), parts[1:]
    rest = [_HOUSE_PREFIX.sub("", part) for part in rest]
    return place.strip(), ", ".join(rest)


def _nominatim(address: str, hint: str = "") -> Point | None:
    """Точка от OpenStreetMap — только дом, в том же населённом пункте и в той же области.

    Свободный поиск по сельским адресам охотно отдаёт одноимённую улицу соседней
    деревни (в «Слободской, ул Советская, 10» находится Бобино Слободского района),
    одноимённое село в другой области или саму улицу без дома (её середина —
    за километр от нужного дома). Точка не там хуже, чем никакой: поверитель
    поедет по ней. Поэтому ответ принимается, только когда в нём есть номер дома,
    среди его частей есть сам населённый пункт (а не район с тем же названием)
    и область та, что в ``GEOCODER_REGION``.
    """
    place, rest = split_address(address, hint)
    if not place or not rest:
        return None
    try:
        response = requests.get(
            NOMINATIM_URL,
            params={
                "q": ", ".join(filter(None, [_region(), place, rest])),
                "format": "jsonv2", "limit": 5, "addressdetails": 1, "countrycodes": "ru", "accept-language": "ru",
            },
            headers={"User-Agent": USER_AGENT},
            timeout=5.0,
        )
        response.raise_for_status()
        found = response.json()
    except (requests.RequestException, ValueError) as exc:
        logger.info("geocode: Nominatim недоступен: %s", exc)
        return None
    wanted = _norm(place)
    candidates: list[tuple[Point, str]] = []
    for item in found if isinstance(found, list) else []:
        if not isinstance(item, dict):
            continue
        details = item.get("address") if isinstance(item.get("address"), dict) else {}
        parts = [_norm(part) for part in str(item.get("display_name", "")).split(",")]
        if wanted not in parts or not details.get("house_number"):
            continue
        if not _in_region(details.get("state", ""), details.get("region", "")):
            continue
        try:
            candidates.append(((float(item["lat"]), float(item["lon"])), str(details.get("suburb") or "")))
        except (KeyError, TypeError, ValueError):
            continue
    return _pick(candidates, address)


def geocode(address: str, hint: str = "") -> Point | None:
    """Точка по адресу или None. Никогда не бросает — карта не должна ронять сохранение адреса.

    ``hint`` — куда едет командировка: помогает, когда адрес записан без населённого пункта.
    """
    address = (address or "").strip()
    current = mode()
    if current == "off" or len(address) < 5:
        return None
    # Найденная точка — на месяц: адреса одни и те же из захода в заход. «Не нашли» не
    # запоминаем — геокодер мог быть недоступен.
    found = cache.remember(cache.key("geocode", CACHE_VERSION, current, address.casefold(), hint.casefold()), 30 * 24 * 3600,
                           lambda: _lookup(current, address, hint))
    return tuple(found) if found else None


def _lookup(current: str, address: str, hint: str) -> Point | None:
    if current in ("auto", "dadata"):
        point = _dadata(address, hint)
        if point or current == "dadata":
            return point
    if current in ("auto", "2gis"):
        point = _dgis(address, hint)
        if point or current == "2gis":
            return point
    return _nominatim(address, hint)
