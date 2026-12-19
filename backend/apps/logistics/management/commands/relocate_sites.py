"""Перепроверить точки адресов командировок по новым правилам точности (apps.logistics.geocode).

Старый геокодер принимал координаты улицы или центра села и одноимённые деревни
в других областях, и эти точки лежат в базе. Команда заново ищет каждый адрес:

* по умолчанию только показывает, что изменится (ничего не пишет);
* ``--apply`` — переносит точку, если новый геокодер нашёл дом дальше ``--min-shift`` метров
  от старой точки (точка с телефона у самого дома в этот радиус укладывается и не трогается);
* ``--clear-unconfirmed`` — вместе с ``--apply`` убирает точки, которые новый геокодер
  не подтвердил. Осторожно: так уйдут и верные точки с телефона там, где геокодер дом не знает.

Nominatim просит не чаще запроса в секунду — команда ждёт между адресами.
"""

from __future__ import annotations

import time

from django.core.management.base import BaseCommand

from apps.logistics import geocode, service
from apps.logistics.matrix import haversine_km
from apps.verification.models import Site


class Command(BaseCommand):
    help = "Перепроверить координаты адресов командировок по новым правилам точности геокодера"

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="записать изменения (без него — только отчёт)")
        parser.add_argument("--clear-unconfirmed", action="store_true",
                            help="с --apply: убрать точки, которые геокодер не подтвердил")
        parser.add_argument("--min-shift", type=int, default=300, help="переносить точку, если сдвиг больше, м")
        parser.add_argument("--limit", type=int, default=0, help="не больше стольких адресов (0 — все)")

    def handle(self, *args, apply: bool, clear_unconfirmed: bool, min_shift: int, limit: int, **options):
        if not geocode.is_enabled():
            self.stderr.write("GEOCODER=off — искать нечем")
            return
        sites = (Site.objects.filter(trip_stops__isnull=False, latitude__isnull=False, longitude__isnull=False)
                 .distinct().order_by("id"))
        if limit:
            sites = sites[:limit]
        moved = kept = unconfirmed = 0
        for index, site in enumerate(sites):
            if index and geocode.mode() not in ("dadata", "2gis"):
                time.sleep(1.0)
            stop = site.trip_stops.select_related("trip").order_by("-id").first()
            hint = stop.trip.destination if stop else ""
            old = (float(site.latitude), float(site.longitude))
            new = geocode.geocode(site.address, hint)
            if new is None:
                unconfirmed += 1
                action = "убрана" if apply and clear_unconfirmed else "не подтверждена"
                self.stdout.write(f"#{site.pk} {site.address}: точка {action}")
                if apply and clear_unconfirmed:
                    site.latitude = site.longitude = None
                    site.save(update_fields=["latitude", "longitude"])
                continue
            shift = haversine_km(old, new) * 1000
            if shift <= min_shift:
                kept += 1
                continue
            moved += 1
            self.stdout.write(f"#{site.pk} {site.address}: сдвиг {shift / 1000:.1f} км"
                              + (" — перенесена" if apply else ""))
            if apply:
                site.latitude, site.longitude = service._coord(new[0]), service._coord(new[1])
                site.save(update_fields=["latitude", "longitude"])
        verb = "перенесено" if apply else "к переносу"
        self.stdout.write(self.style.SUCCESS(
            f"Точно на месте: {kept}, {verb}: {moved}, не подтверждено геокодером: {unconfirmed}"
        ))
