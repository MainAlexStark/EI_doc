/** «Все выезды» — общий список выездов за всё время: город, командировки, заходы по закупкам.
 *
 *  Сгруппирован по дню выезда (свежие сверху), поиск и фильтры — как в журнале: строка
 *  поиска и свёрнутая панель «Фильтры» (вид, состояние, сотрудник, период). Страницы
 *  догружаются кнопкой «Показать ещё», чтобы группы по датам не рвались.
 *  Сервер: GET /api/trips/?q=&kind=&status=&employee=&date_from=&date_to=&page= (TripListView). */

import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchEmployees, fetchTripsPage, type Employee, type TripBrief, type TripFilters } from "../../api";
import { TripCard } from "../../components/Trips";
import { errorText, plural } from "../../components/tripUtil";
import { EmptyState } from "../../ui/EmptyState";
import Icon from "../../ui/Icon";
import { Alert, SearchField } from "../../ui/controls";
import { PHONE, useMediaQuery } from "../../ui/hooks";
import { useModeAction } from "../../ui/modeActions";
import { SkeletonList } from "../../ui/Skeleton";
import type { ModeProps } from "../types";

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
    <div className="narrow">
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
          <p className="sub" style={{ margin: "0 4px 4px" }}>
            {searching ? "Найдено" : "Всего"}: {tripsWord(total)}
            {loading && <span className="spinner sm" style={{ marginLeft: 8, verticalAlign: -2 }} />}
          </p>
          {groups.map(([day, trips]) => (
            <section key={day}>
              <div className="list-section">
                {day === NO_DATE ? "Без даты" : dayTitle(day)} <span className="count">{trips.length}</span>
              </div>
              <div className="card-list">
                {trips.map((trip) => <TripCard key={trip.id} trip={trip} showLead onOpen={() => open(trip)} />)}
              </div>
            </section>
          ))}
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
