"""Витрина для разработки: заявки, выезды, командировки, закупки, приёмки, задачи.

    python manage.py seed_showcase

Только для локальной проверки интерфейса (local_sqlite). Повторный запуск ничего
не дублирует: всё заводится через get_or_create по устойчивым ключам.
"""

from datetime import time, timedelta
from decimal import Decimal

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.catalog.models import District
from apps.core.models import Employee, User
from apps.hub.models import Request
from apps.logistics.models import Procurement, Trip, TripStop
from apps.tasks.models import Task
from apps.verification.models import Client, Site, WorkOrder

PEOPLE = [
    ("owner@ei.test", "owner", "Сергеев Олег Петрович", "Директор", "0001"),
    ("manager@ei.test", "manager", "Петрова Анна Игоревна", "Менеджер", "0002"),
    ("verifier@ei.test", "verifier", "Иванов Пётр Сергеевич", "Поверитель", "0003"),
    ("verifier2@ei.test", "verifier", "Смирнов Алексей Николаевич", "Поверитель", "0004"),
    ("verifier3@ei.test", "verifier", "Кузнецова Мария Андреевна", "Поверитель", "0005"),
]

REQUESTS = [
    ("site", "new", "Лебедева Ольга", "+7 912 334-11-20", "г. Киров, ул. Воровского, 112, кв. 45", "Киров", "2 счётчика воды (ГВС, ХВС)"),
    ("site", "new", "Козлов Дмитрий", "+7 922 901-44-03", "г. Киров, Октябрьский пр-т, 98, кв. 12", "Киров", "Счётчик ХВС"),
    ("phone", "new", "Николаева Татьяна", "+7 909 140-78-55", "г. Яранск, ул. Кирова, 21, кв. 3", "Яранск", "3 счётчика"),
    ("site", "new", "ООО «Вятка-Агро»", "+7 8332 21-40-90", "г. Киров, ул. Production, 7", "Киров", "Манометры, 12 шт., забрать с предприятия"),
    ("site", "routed", "Морозов Игорь", "+7 912 700-12-12", "г. Киров, ул. Ленина, 150, кв. 8", "Киров", "2 счётчика воды"),
    ("phone", "routed", "Волкова Светлана", "+7 900 555-66-77", "г. Киров, ул. Карла Маркса, 44, кв. 90", "Киров", "Счётчик ГВС"),
    ("site", "confirmed", "Павлов Андрей", "+7 922 111-23-45", "г. Яранск, ул. Свободы, 5", "Яранск", "4 счётчика (две квартиры)"),
    ("email", "confirmed", "Сорокина Наталья", "+7 953 444-09-09", "г. Киров, ул. Московская, 25, кв. 61", "Киров", "Счётчик ХВС"),
    ("site", "done", "Егоров Виктор", "+7 912 202-30-40", "г. Киров, ул. Профсоюзная, 3, кв. 17", "Киров", "2 счётчика"),
    ("site", "cancelled", "Фёдорова Ирина", "+7 922 600-70-80", "г. Киров, ул. Горького, 60", "Киров", "Счётчик ХВС"),
    ("site", "spam", "test", "", "аааа", "", ""),
    ("phone", "new", "Григорьев Олег", "+7 919 515-25-35", "Слободской р-н, д. Стулово, ул. Новая, 4", "Слободской", "Счётчики, частный дом"),
]


class Command(BaseCommand):
    help = "Демо-данные для проверки интерфейса (только разработка)"

    def add_arguments(self, parser):
        parser.add_argument("--force", action="store_true", help="Запустить не на SQLite (только для тестовых стендов)")

    @transaction.atomic
    def handle(self, *args, **options):
        if "sqlite" not in settings.DATABASES["default"]["ENGINE"] and not options["force"]:
            raise CommandError("seed_showcase — только для локальной базы SQLite: на боевой он перепишет сотрудников и наряды")
        today = timezone.localdate()
        now = timezone.now()

        staff: dict[str, Employee] = {}
        for index, (email, role, full_name, position, tab) in enumerate(PEOPLE):
            user, _ = User.objects.get_or_create(email=email, defaults={"role": role})
            last, first, *_ = full_name.split()
            user.role, user.first_name, user.last_name = role, first, last
            if _:
                user.set_password("demo12345")
            user.save()
            employee = Employee.objects.filter(user=user).first()
            if employee is None:
                employee = Employee(user=user, tab_number=tab)
            employee.user = user
            employee.full_name = full_name
            employee.short_name = f"{last} {first[0]}."
            employee.position = position
            employee.is_active = True
            employee.save()
            staff[email] = employee
        ivanov, smirnov, kuznetsova = staff["verifier@ei.test"], staff["verifier2@ei.test"], staff["verifier3@ei.test"]
        petrova = staff["manager@ei.test"]

        districts = {name: District.objects.get_or_create(name=name, defaults={"is_active": True})[0]
                     for name in ("Киров", "Яранск", "Слободской", "Котельнич", "Советск")}

        # --- заявки --------------------------------------------------------
        for index, (source, status, name, phone, address, district, si) in enumerate(REQUESTS):
            request, created = Request.objects.get_or_create(
                contact_name=name, address=address,
                defaults={
                    "source": source, "status": status, "contact_phone": phone, "si_description": si,
                    "district": districts.get(district), "consent_given": True,
                    "estimated_price": Decimal("600") if "счётчик" in si.lower() else None,
                },
            )
            if created:
                Request.objects.filter(pk=request.pk).update(created_at=now - timedelta(hours=3 + index * 7))
                if status in ("routed", "confirmed", "done"):
                    request.assigned_employee = [ivanov, smirnov, kuznetsova][index % 3]
                    request.suggested_employee = request.assigned_employee
                    request.save()

        # --- заказчики и объекты -------------------------------------------
        def client(kind, name, inn="", address=""):
            c, _ = Client.objects.get_or_create(name=name, defaults={"kind": kind, "inn": inn, "legal_address": address})
            return c

        def site(owner, address, district):
            s, _ = Site.objects.get_or_create(address=address, defaults={"client": owner, "district": districts.get(district)})
            return s

        people = [
            (client("person", "Морозов Игорь"), "г. Киров, ул. Ленина, 150, кв. 8", "Киров", time(8), time(10), "+7 912 700-12-12", 2),
            (client("person", "Волкова Светлана"), "г. Киров, ул. Карла Маркса, 44, кв. 90", "Киров", time(10), time(12), "+7 900 555-66-77", 1),
            (client("person", "Сорокина Наталья"), "г. Киров, ул. Московская, 25, кв. 61", "Киров", time(12), time(14), "+7 953 444-09-09", 1),
            (client("person", "Белов Артём"), "г. Киров, ул. Попова, 33, кв. 5", "Киров", time(14), time(16), "+7 912 303-03-03", 3),
        ]
        vyatka = client("org", "ООО «Вятка-Агро»", "4345123456", "г. Киров, ул. Производственная, 7")
        yaransk = [
            (client("person", "Павлов Андрей"), "г. Яранск, ул. Свободы, 5", "Яранск", time(9), time(11), "+7 922 111-23-45", 4),
            (client("person", "Николаева Татьяна"), "г. Яранск, ул. Кирова, 21, кв. 3", "Яранск", time(11), time(13), "+7 909 140-78-55", 3),
        ]

        def city_day(title, lead, day, rows, pickup=None):
            trip, _ = Trip.objects.get_or_create(
                kind="city", title=title, date_start=day,
                defaults={"date_end": day, "status": "active" if day == today else "planned", "lead": lead,
                          "destination": title.split("·")[0].strip()},
            )
            for position, (owner, address, district, start, end, phone, count) in enumerate(rows, start=1):
                TripStop.objects.get_or_create(
                    trip=trip, position=position,
                    defaults={"site": site(owner, address, district), "client": owner, "planned_date": day,
                              "window_start": start, "window_end": end, "contact_name": owner.name,
                              "contact_phone": phone, "planned_count": count, "service_minutes": 30,
                              "status": "done" if (day == today and position == 1) else "planned",
                              "visited_at": now if (day == today and position == 1) else None},
                )
            if pickup:
                owner, address = pickup
                TripStop.objects.get_or_create(
                    trip=trip, position=len(rows) + 1,
                    defaults={"site": site(owner, address, "Киров"), "client": owner, "planned_date": day,
                              "purpose": "pickup", "contact_name": "Главный механик", "contact_phone": "+7 8332 21-40-90",
                              "planned_count": 12, "note": "Коробка с манометрами на проходной"},
                )
            return trip

        city_day("Киров · Иванов", ivanov, today, people[:3], pickup=(vyatka, "г. Киров, ул. Производственная, 7"))
        city_day("Яранск · Кузнецова", kuznetsova, today, yaransk)
        city_day("Киров · Смирнов", smirnov, today + timedelta(days=1), people[3:])

        # --- командировки --------------------------------------------------
        sl_school = client("org", "МКОУ СОШ с. Шестаково", "4329001122", "Слободской р-н, с. Шестаково")
        kot_vod = client("org", "МУП «Водоканал» г. Котельнич", "4313002233", "г. Котельнич, ул. Луначарского, 9")
        classic, _ = Trip.objects.get_or_create(
            kind="classic", title="Слободской район",
            defaults={"destination": "Слободской р-н", "date_start": today - timedelta(days=1), "date_end": today + timedelta(days=2),
                      "status": "active", "lead": smirnov, "note": "Счётчики в сёлах по заявкам администрации"},
        )
        classic.members.add(ivanov)
        for position, (owner, address, offset, count) in enumerate([
            (sl_school, "Слободской р-н, с. Шестаково, ул. Школьная, 1", -1, 6),
            (client("person", "Григорьев Олег"), "Слободской р-н, д. Стулово, ул. Новая, 4", 0, 2),
            (client("person", "Захарова Нина"), "Слободской р-н, с. Ильинское, ул. Центральная, 12", 1, 2),
        ], start=1):
            TripStop.objects.get_or_create(
                trip=classic, position=position,
                defaults={"site": site(owner, address, "Слободской"), "client": owner,
                          "planned_date": today + timedelta(days=offset), "planned_count": count,
                          "status": "done" if offset < 0 else "planned"},
            )
        Trip.objects.get_or_create(
            kind="classic", title="Котельнич и Советск",
            defaults={"destination": "Котельнич, Советск", "date_start": today + timedelta(days=7),
                      "date_end": today + timedelta(days=9), "status": "planned", "lead": ivanov},
        )

        # --- закупки -------------------------------------------------------
        proc, _ = Procurement.objects.get_or_create(
            number="0340300012326000145",
            defaults={"law": "44", "title": "Поверка приборов учёта воды в муниципальных учреждениях", "customer": kot_vod,
                      "contract_number": "145/26", "contract_date": today - timedelta(days=20),
                      "date_start": today - timedelta(days=10), "deadline": today + timedelta(days=5),
                      "amount": Decimal("184500.00"), "status": "active", "responsible": petrova,
                      "contact": "Ведущий инженер, +7 83342 4-11-22"},
        )
        Procurement.objects.get_or_create(
            number="32615004411",
            defaults={"law": "223", "title": "Поверка манометров котельной", "customer": vyatka,
                      "deadline": today + timedelta(days=40), "amount": Decimal("36000.00"),
                      "status": "preparing", "responsible": petrova},
        )
        ptrip, _ = Trip.objects.get_or_create(
            kind="procurement", title="Котельнич — контракт 145/26",
            defaults={"procurement": proc, "destination": "г. Котельнич", "date_start": today + timedelta(days=2),
                      "date_end": today + timedelta(days=3), "status": "planned", "lead": ivanov},
        )

        # --- приёмки (лаборатория) -----------------------------------------
        lab_clients = [
            (client("org", "ООО «ТеплоСервис»", "4345998877", "г. Киров, ул. Щорса, 66"), "in_progress", 2),
            (client("org", "ИП Кротов А. В.", "434500112233", "г. Киров, ул. Комсомольская, 3"), "planned", 0),
            (vyatka, "done", 5),
        ]
        for owner, status, back in lab_clients:
            site_obj = site(owner, owner.legal_address or owner.name, "Киров")
            WorkOrder.objects.get_or_create(
                kind="lab", client=owner, site=site_obj,
                defaults={"assigned_employee": [ivanov, smirnov, kuznetsova][back % 3], "status": status,
                          "received_at": now - timedelta(days=back), "contact": "+7 8332 00-00-00",
                          "note": "Манометры и счётчики в коробке", "closed_at": now if status == "done" else None},
            )

        # --- задачи --------------------------------------------------------
        for title, who, offset, priority, status in [
            ("Продлить аттестацию эталона УПСЖ-3", staff["owner@ei.test"], -2, "high", "todo"),
            ("Отправить журнал за ноябрь главному метрологу", petrova, 0, "urgent", "in_progress"),
            ("Подготовить пропуска на объект в Котельниче", petrova, 1, "normal", "todo"),
            ("Сверить протоколы Слободского района", smirnov, 3, "normal", "todo"),
            ("Заменить уплотнители на стенде", ivanov, -1, "low", "todo"),
            ("Обзвонить клиентов на завтра", kuznetsova, 0, "normal", "todo"),
            ("Загрузить протоколы в Аршин", staff["owner@ei.test"], 2, "high", "todo"),
            ("Закрыть акты по ТеплоСервис", ivanov, -5, "normal", "done"),
        ]:
            Task.objects.get_or_create(
                title=title,
                defaults={"assignee": who, "created_by": staff["owner@ei.test"], "due_date": today + timedelta(days=offset),
                          "priority": priority, "status": status, "completed_at": now if status == "done" else None},
            )

        # Как в logistics.service.add_stop: у каждого адреса — свой наряд, иначе «Поверять» некуда открыть.
        seeded = ["Киров · Иванов", "Яранск · Кузнецова", "Киров · Смирнов", "Слободской район"]
        for stop in TripStop.objects.filter(work_order__isnull=True, trip__title__in=seeded).select_related("trip"):
            stop.work_order = WorkOrder.objects.create(
                client=stop.client, site=stop.site, assigned_employee=stop.trip.lead,
                scheduled_date=stop.planned_date, note=f"Командировка: {stop.trip.title}",
            )
            stop.save(update_fields=["work_order"])

        self.stdout.write(self.style.SUCCESS(
            f"Готово: заявок {Request.objects.count()}, выездов {Trip.objects.count()}, "
            f"остановок {TripStop.objects.count()}, закупок {Procurement.objects.count()}, "
            f"приёмок {WorkOrder.objects.filter(kind='lab').count()}, задач {Task.objects.count()}"
        ))
        self.stdout.write("Входы: owner@ / manager@ / verifier@ / verifier2@ / verifier3@ei.test — пароль demo12345")
