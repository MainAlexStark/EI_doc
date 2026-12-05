/** «Все выезды» — общий список выездов за всё время: город, командировки, заходы по закупкам.
 *
 *  Сгруппирован по дню выезда (свежие сверху), поиск и фильтры — как в журнале: строка
 *  поиска и свёрнутая панель «Фильтры» (вид, состояние, сотрудник, период). На компьютере —
 *  общая список-таблица ui/ListTable (одна строка — один выезд, клик по «Даты» меняет порядок). Страницы
 *  догружаются кнопкой «Показать ещё», чтобы группы по датам не рвались.
 *  Сервер: GET /api/trips/?q=&kind=&status=&employee=&date_from=&date_to=&page= (TripListView). */

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { fetchEmployees, fetchTripsPage, type Employee, type TripBrief, type TripFilters } from "../../api";
import { TRIP_TONE, dateRange, errorText, instruments, plural } from "../../components/tripUtil";
import { EmptyState } from "../../ui/EmptyState";
import Icon from "../../ui/Icon";
import { Alert, SearchField } from "../../ui/controls";
import { PHONE, useMediaQuery } from "../../ui/hooks";
import { ChevronCell, ListTable, rowLink } from "../../ui/ListTable";
import { useModeAction } from "../../ui/modeActions";
import { SkeletonList } from "../../ui/Skeleton";
import type { ModeProps } from "../types";
import "./all-trips.css";

const PAGE_SIZE = 100;
const FILTERS_KEY = "ei_doc_all_trips_filters";
const NO_DATE = "none";

const STATUS_OPTIONS = [
  { value: "", label: "любое" },
  { value: "planned,active", label: "идут и предстоят" },
  { value: "done", label: "завершены" },
  { value: "cancelled", label: "отменены" },
];

type Filters = Omit<TripFilters, "page" | "page_size">;

function loadFilters(): Filters {
  try {
    const saved = JSON.parse(sessionStorage.getItem(FILTERS_KEY) ?? "null") as Filters | null;
    if (saved && typeof saved === "object") return saved;
  } catch {
    /* хранилище недоступно */
  }
  return {};
}

/** «пятница, 5 декабря» — год только у прошлых лет. */
function dayTitle(iso: string): string {
  const date = new Date(`${iso}T12:00:00`);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
}

const KIND: Record<TripBrief["kind"], string> = { city: "город", classic: "командировка", procurement: "по закупке" };

/** «Иванов П. С. +2» — старший и сколько с ним. */
const people = (trip: TripBrief) =>
  trip.members.length ? `${trip.lead.full_name} +${trip.members.length}` : trip.lead.full_name;

const tripsWord = (n: number) => `${n} ${plural(n, "выезд", "выезда", "выездов")}`;

export default function AllTripsMode({ isManager, go }: ModeProps) {
  const phone = useMediaQuery(PHONE);
  const [filters, setFiltersState] = useState<Filters>(loadFilters);
  const [rows, setRows] = useState<TripBrief[] | null>(null);
  const [total, setTotal] = useState(0);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [showFilters, setShowFilters] = useState(false);

  const setFilters = useCallback((next: Filters) => {
    try {
      sessionStorage.setItem(FILTERS_KEY, JSON.stringify(next));
    } catch {
      /* не страшно */
    }
    setFiltersState(next);
  }, []);
  const update = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });

  // Палитра команд: «найти выезд» — открыть список уже с запросом.
  useModeAction("all-trips", { search: (q) => typeof q === "string" && setFilters({ q }) });

  useEffect(() => {
    if (isManager) fetchEmployees().then(setEmployees).catch(() => undefined);
  }, [isManager]);

  const load = useCallback(async (active: Filters, page: number) => {
    setLoading(true);
    setError("");
    try {
      const result = await fetchTripsPage({ ...active, page, page_size: PAGE_SIZE });
      setRows((current) => (page === 1 || !current ? result.results : [...current, ...result.results]));
      setTotal(result.count);
      setNextPage(result.next_page);
    } catch (exc) {
      setError(errorText(exc, "Не удалось загрузить выезды"));
      if (page === 1) setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  // Поиск не дёргает сервер на каждую букву.
  useEffect(() => {
    const timer = setTimeout(() => void load(filters, 1), filters.q ? 300 : 0);
    return () => clearTimeout(timer);
  }, [filters, load]);

  const groups = useMemo(() => {
    const map = new Map<string, TripBrief[]>();
    for (const trip of rows ?? []) {
      const key = trip.date_start ?? NO_DATE;
      const list = map.get(key);
      if (list) list.push(trip);
      else map.set(key, [trip]);
    }
    // Сервер отдаёт от поздних к ранним; выезды без даты — в конце.
    const dated = [...map.entries()].filter(([key]) => key !== NO_DATE);
    const undated = map.get(NO_DATE);
    return undated ? [...dated, [NO_DATE, undated] as [string, TripBrief[]]] : dated;
  }, [rows]);

  const filtered = Boolean(filters.kind || filters.status || filters.employee || filters.date_from || filters.date_to);
  const searching = Boolean(filters.q) || filtered;

  const open = (trip: TripBrief) =>
    go(trip.kind === "city" ? "city" : "trips", { action: "open-trip", payload: trip.id });

  return (
    <div className="all-trips">
      <div className="filters">
        <SearchField
          value={filters.q ?? ""}
          onChange={(q) => update({ q })}
          placeholder="Название, район, адрес, клиент, сотрудник, № закупки"
          className="grow"
        />
        <button
          type="button"
          className={showFilters || filtered ? "tinted" : ""}
          aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
        >
          <Icon name="filter" size={16} />
          Фильтры{filtered ? " · есть" : ""}
        </button>
        {(phone || showFilters) && <span className="flex-break" />}
        {showFilters && <>
          <div className="field">
            <label htmlFor="all-trips-kind">Вид</label>
            <select id="all-trips-kind" value={filters.kind ?? ""} onChange={(event) => update({ kind: event.target.value as Filters["kind"] })}>
              <option value="">все</option>
              <option value="city">по городу</option>
              <option value="classic">командировки</option>
              <option value="procurement">по закупкам</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="all-trips-status">Состояние</label>
            <select id="all-trips-status" value={filters.status ?? ""} onChange={(event) => update({ status: event.target.value })}>
              {STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </div>
          {isManager && employees.length > 0 && (
            <div className="field">
              <label htmlFor="all-trips-employee">Сотрудник</label>
              <select
                id="all-trips-employee"
                value={filters.employee ?? ""}
                onChange={(event) => update({ employee: event.target.value ? Number(event.target.value) : "" })}
              >
                <option value="">все</option>
                {employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.full_name}</option>)}
              </select>
            </div>
          )}
          <div className="field date">
            <label htmlFor="all-trips-from">С</label>
            <input id="all-trips-from" type="date" value={filters.date_from ?? ""} onChange={(event) => update({ date_from: event.target.value })} />
          </div>
          <div className="field date">
            <label htmlFor="all-trips-to">по</label>
            <input id="all-trips-to" type="date" value={filters.date_to ?? ""} onChange={(event) => update({ date_to: event.target.value })} />
          </div>
        </>}
        {searching && (
          <button type="button" className="ghost" onClick={() => setFilters({})}>
            Сбросить
          </button>
        )}
      </div>

      {error && <Alert onClose={() => setError("")}>{error}</Alert>}

      {rows == null && <SkeletonList rows={5} label="Загружаю выезды…" />}

      {rows != null && rows.length === 0 && !loading && !error && (
        <EmptyState icon="car" title={searching ? "Под эти условия ничего не попало" : "Выездов пока нет"}>
          {searching
            ? "Измените запрос или сбросьте фильтры."
            : "Здесь появятся все выезды фирмы: по городу, командировки и заходы по закупкам."}
        </EmptyState>
      )}

      {rows != null && rows.length > 0 && (
        <>
          <p className="sub all-trips-total">
            {searching ? "Найдено" : "Всего"}: {tripsWord(total)}
            {loading && <span className="spinner sm" style={{ marginLeft: 8, verticalAlign: -2 }} />}
          </p>

          <ListTable label="Все выезды">
            <thead>
              <tr>
                <th>Выезд</th>
                <th className="hide-sm">
                  <button type="button" className="th-sort" onClick={() => update({ ordering: filters.ordering === "date" ? "" : "date" })}
                    title={filters.ordering === "date" ? "Сначала свежие" : "Сначала давние"}>
                    Даты <span className={filters.ordering === "date" ? "flip" : ""}><Icon name="chevronDown" size={12} /></span>
                  </button>
                </th>
                <th className="hide-sm">Кто едет</th>
                <th className="hide-sm">Статус</th>
                <th className="num">Адреса</th>
                <th aria-hidden="true" />
              </tr>
            </thead>
            <tbody>
              {groups.map(([day, trips]) => (
                <Fragment key={day}>
                  <tr className="group-row">
                    <td colSpan={6}>{day === NO_DATE ? "Без даты" : dayTitle(day)} <span className="count">{trips.length}</span></td>
                  </tr>
                  {trips.map((trip) => {
                    const where = [KIND[trip.kind], trip.destination && trip.destination !== trip.title ? trip.destination : ""].filter(Boolean).join(" · ");
                    return (
                      <tr key={trip.id} {...rowLink(() => open(trip), trip.status === "cancelled" ? "is-off" : trip.status === "active" ? "is-live" : "")}>
                        <td className="lt-main">
                          <b>{trip.title}</b>
                          <div className="sub hide-sm">{where}</div>
                          <div className="sub only-sm">{[dateRange(trip.date_start, trip.date_end), where, people(trip), trip.status_display].filter(Boolean).join(" · ")}</div>
                        </td>
                        <td className="nowrap hide-sm">{dateRange(trip.date_start, trip.date_end)}</td>
                        <td className="nowrap hide-sm">{people(trip)}</td>
                        <td className="hide-sm">
                          <div className="lt-pills">
                            <span className={`pill ${TRIP_TONE[trip.status]}`}>{trip.status_display}</span>
                            {trip.procurement && <span className="pill purple plain">Закупка {trip.procurement.label}</span>}
                          </div>
                        </td>
                        <td className="num">
                          <span className="data">{trip.stops_total > 0 ? `${trip.stops_done}/${trip.stops_total}` : "—"}</span>
                          {trip.instruments_entered > 0 && <div className="sub">{instruments(trip.instruments_entered)}</div>}
                        </td>
                        <ChevronCell />
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </ListTable>

          {nextPage != null && (
            <div className="row" style={{ justifyContent: "center", margin: "16px 0" }}>
              <button type="button" disabled={loading} onClick={() => void load(filters, nextPage)}>
                {loading ? "Загружаю…" : `Показать ещё · осталось ${total - rows.length}`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
