/** «Все выезды» — общий список выездов за всё время: город, командировки, заходы по закупкам.
 *
 *  Сгруппирован по дню выезда (свежие сверху), поиск и фильтры — как в журнале: строка
 *  поиска и свёрнутая панель «Фильтры» (вид, состояние, сотрудник, период). На компьютере —
 *  таблица (одна строка — один выезд, клик по «Даты» меняет порядок), на телефоне — строки m-list. Страницы
 *  догружаются кнопкой «Показать ещё», чтобы группы по датам не рвались.
 *  Сервер: GET /api/trips/?q=&kind=&status=&employee=&date_from=&date_to=&page= (TripListView). */

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { fetchEmployees, fetchTripsPage, type Employee, type TripBrief, type TripFilters } from "../../api";
import { dateRange, errorText, plural } from "../../components/tripUtil";
import { EmptyState } from "../../ui/EmptyState";
import Icon from "../../ui/Icon";
import { Alert, SearchField } from "../../ui/controls";
import { PHONE, useMediaQuery } from "../../ui/hooks";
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

const progress = (trip: TripBrief) => (trip.stops_total > 0 ? `${trip.stops_done}/${trip.stops_total}` : "");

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

          {phone ? (
            <div className="m-list">
              {groups.map(([day, trips]) => (
                <Fragment key={day}>
                  <div className="all-trips-day">{day === NO_DATE ? "Без даты" : dayTitle(day)} <span className="count">{trips.length}</span></div>
                  {trips.map((trip) => (
                    <button type="button" className="m-row" key={trip.id} onClick={() => open(trip)}>
                      <div className="grow">
                        <div className="row" style={{ justifyContent: "space-between" }}>
                          <span className="m-title">{trip.title}</span>
                          <span className="sub num">{progress(trip)}</span>
                        </div>
                        <div className="m-meta">{[KIND[trip.kind], trip.status_display, people(trip)].filter(Boolean).join(" · ")}</div>
                      </div>
                    </button>
                  ))}
                </Fragment>
              ))}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table all-trips-table">
                <thead>
                  <tr>
                    <th>
                      <button type="button" className="th-sort" onClick={() => update({ ordering: filters.ordering === "date" ? "" : "date" })}
                        title={filters.ordering === "date" ? "Сначала свежие" : "Сначала давние"}>
                        Даты <span className={filters.ordering === "date" ? "flip" : ""}><Icon name="chevronDown" size={12} /></span>
                      </button>
                    </th>
                    <th>Выезд</th>
                    <th>Вид</th>
                    <th>Состояние</th>
                    <th>Кто едет</th>
                    <th>Закупка</th>
                    <th className="right">Адреса</th>
                    <th className="right">Приборы</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map(([day, trips]) => (
                    <Fragment key={day}>
                      <tr className="group-row">
                        <td colSpan={8}>{day === NO_DATE ? "Без даты" : dayTitle(day)} <span className="count">{trips.length}</span></td>
                      </tr>
                      {trips.map((trip) => (
                        <tr key={trip.id} className={`clickable ${trip.status === "cancelled" ? "cancelled" : ""}`} onClick={() => open(trip)}>
                          <td className="num">{dateRange(trip.date_start, trip.date_end)}</td>
                          <td>
                            <div className="cell-main">{trip.title}</div>
                            {trip.destination && trip.destination !== trip.title && <div className="sub">{trip.destination}</div>}
                          </td>
                          <td className="nowrap">{KIND[trip.kind]}</td>
                          <td className="nowrap"><span className={`st ${trip.status}`}>{trip.status_display}</span></td>
                          <td>{people(trip)}</td>
                          <td className="nowrap">{trip.procurement ? trip.procurement.label : <span className="muted">—</span>}</td>
                          <td className="num right">{trip.stops_total > 0 ? `${trip.stops_done} из ${trip.stops_total}` : <span className="muted">—</span>}</td>
                          <td className="num right">{trip.instruments_entered || <span className="muted">—</span>}</td>
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}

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
