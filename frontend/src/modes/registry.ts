/** Реестр режимов и разделов оболочки (docs/rebuild.md, «Восемь режимов»).
 *
 * Чтобы пересобрать режим, замените его модуль: `frontend/src/modes/<key>/index.tsx`
 * (default export — компонент с пропсами ModeProps). Строку реестра трогать не нужно;
 * поменять название, иконку, права или главное действие — здесь, одной строкой. */

import { lazy } from "react";
import type { Access, SectionDef, SectionKey } from "./types";

const all = () => true;
const manager = (a: Access) => a.isManager;
const control = (a: Access) => a.isControl;
/** Почта фирмы — владелец, руководитель, менеджер (apps.mailbox.access.MAIL_ROLES). */
const mail = (a: Access) => ["owner", "head", "manager"].includes(a.role ?? "");

/** Публичный сайт фирмы (urls.py: "schetchiki/" и "biznes/" — Landing). */
export const SITE_URL = "/schetchiki/";

export const SECTIONS: SectionDef[] = [
  {
    key: "today", title: "Сегодня", short: "Сегодня", icon: "sun", group: "home",
    description: "Что ждёт сегодня: адреса, приёмки, заявки",
    component: lazy(() => import("./today")), keywords: "главная домой день",
  },

  // --- Экраны (в навигации — разделы-хабы, см. HUBS ниже) --------------------------------------------------------
  {
    key: "city", title: "Город", short: "Город", icon: "route", digit: 1, group: "modes",
    description: "Выезды по Кирову и Яранску: адреса дня, окна, забор коробок",
    component: lazy(() => import("./city")),
    primary: { label: "Новое", icon: "plus", action: "new" },  // меню: Запись / Забрать коробку
    keywords: "выезды адреса день маршрут киров яранск забрать коробку",
  },
  {
    key: "trips", title: "Командировки", short: "Поездки", icon: "car", digit: 2, group: "modes",
    description: "Поездки на несколько дней: районы, сёла, адреса по дням, офлайн",
    component: lazy(() => import("./trips")),
    primary: { label: "Командировка", icon: "plus", action: "new" },
    keywords: "командировка поездка район село выезд",
  },
  {
    key: "all-trips", title: "Все выезды", short: "Все выезды", icon: "history", group: "modes",
    description: "Все выезды за всё время по датам: поиск и фильтры",
    component: lazy(() => import("./all-trips")),
    keywords: "все выезды список архив история командировки город закупки поиск",
  },
  {
    key: "procurements", title: "Закупки", short: "Закупки", icon: "contract", digit: 3, group: "modes",
    description: "Контракты 44/223-ФЗ: документы, требования, план-факт",
    component: lazy(() => import("./procurements")),
    primary: { label: "Закупка", icon: "plus", action: "new", visible: manager },
    keywords: "закупка контракт 44-фз 223-фз тз пропуск тендер",
  },
  {
    key: "intake", title: "Приёмки", short: "Приёмки", icon: "box", digit: 4, group: "modes",
    description: "Клиент принёс приборы: заказчик, список, акт, поверка, выдача",
    component: lazy(() => import("./intake")),
    primary: { label: "Приёмка", icon: "plus", action: "new" },
    keywords: "приём приемка коробка акт выдача лаборатория заказ",
  },
  {
    key: "site", title: "Сайт", short: "Сайт", icon: "globe", digit: 5, group: "modes",
    description: "Одностраничник фирмы с формой заявки — откроется в новой вкладке",
    href: SITE_URL, keywords: "сайт лендинг страница клиенты",
  },
  {
    key: "requests", title: "Заявки", short: "Заявки", icon: "inbox", digit: 6, group: "modes",
    description: "Входящие с сайта и по телефону: разбор на потоке, назначение",
    visible: manager, component: lazy(() => import("./requests")), flush: true,
    primary: { label: "Запись", icon: "phone", action: "new" },
    keywords: "заявка входящие сайт телефон назначить",
  },
  {
    key: "si-templates", title: "Шаблоны поверки СИ", short: "Шаблоны", icon: "layers", digit: 7, group: "modes",
    description: "Тип в ФИФ → методика → шаблон протокола вместе с ассистентом",
    component: lazy(() => import("./si-templates")), flush: true,
    primary: { label: "Новый шаблон", icon: "plus", action: "new" },
    keywords: "шаблон протокол методика фиф аршин тип си поверка метролог проверка",
  },
  {
    key: "att-templates", title: "Шаблоны аттестации", short: "Аттестация", icon: "shield", digit: 8, group: "modes",
    description: "Аттестация ИО по ГОСТ Р 8.568: план, формулы, протокол",
    visible: manager, component: lazy(() => import("./att-templates")),
    primary: { label: "Новый шаблон", icon: "plus", action: "new" },
    keywords: "аттестация испытательное оборудование ио гост 8.568 холодильник термостат шкаф камера план формулы",
  },

  // --- Работа ------------------------------------------------------------
  {
    key: "control", title: "Панель", short: "Панель", icon: "chart", group: "work",
    description: "Работа всех сотрудников за день", visible: control,
    component: lazy(() => import("./work/control")), keywords: "дашборд руководство сводка",
  },
  {
    key: "mail", title: "Почта", short: "Почта", icon: "mail", group: "work",
    description: "Ящики фирмы на Timeweb: входящие, ответы, пересылка", visible: mail,
    component: lazy(() => import("./mail")), flush: true,
    primary: { label: "Написать", icon: "pen", action: "new" },
    keywords: "почта письмо ящик email info ответить переслать timeweb входящие",
  },
  {
    key: "journal", title: "Журнал", short: "Журнал", icon: "doc", group: "work",
    description: "Протоколы поверки, нумерация, Аршин",
    component: lazy(() => import("./work/journal")), keywords: "протокол журнал нормоконтроль аршин",
  },
  {
    key: "availability", title: "График", short: "График", icon: "calendar", group: "work",
    description: "Кто когда может выезжать и чем занят",
    component: lazy(() => import("./work/availability")), flush: true, keywords: "календарь расписание смены",
  },
  {
    key: "tasks", title: "Задачи", short: "Задачи", icon: "tasks", group: "work",
    description: "Поручения и сроки", component: lazy(() => import("./work/tasks")), keywords: "задача поручение",
    primary: { label: "Задача", icon: "plus", action: "new" },
  },
  {
    key: "assistant", title: "Ассистент", short: "Ассистент", icon: "sparkle", group: "work",
    description: "Метролог-помощник: ФГИС «Аршин», методики, файлы компании",
    component: lazy(() => import("./work/assistant")), flush: true, keywords: "чат ии помощник",
  },

  // --- Справочники -------------------------------------------------------
  {
    key: "si-types", title: "Типы СИ", short: "Типы СИ", icon: "gauge", group: "reference",
    description: "Справочник средств измерений",
    primary: { label: "Новый тип", icon: "plus", action: "new" },
    component: lazy(() => import("./work/si-types")), keywords: "тип си справочник реестр",
  },
  {
    key: "staff", title: "Сотрудники", short: "Люди", icon: "users", group: "reference",
    description: "Учётные записи, роли, аттестация", visible: control,
    primary: { label: "Сотрудник", icon: "plus", action: "new" },
    component: lazy(() => import("./work/staff")), keywords: "сотрудник пользователь роль",
  },
];

export const SECTION_BY_KEY = new Map(SECTIONS.map((section) => [section.key, section]));

// =====================================================================
// v3 (30.11.2026): навигация по РАЗДЕЛАМ-ХАБАМ. Боковая панель — 5–9 понятных
// пунктов вместо 17; родственные экраны — вкладками в шапке раздела.
// Ключи экранов (#/city, #/journal…) не меняются — старые ссылки и go() работают.
// =====================================================================

export type HubKey = "home" | "requests" | "field" | "intake" | "journal" | "team" | "mail" | "reference" | "assistant";

export type HubDef = {
  key: HubKey;
  title: string;
  /** Подпись в таб-баре телефона. */
  short: string;
  icon: import("../ui/Icon").IconName;
  /** «main» — повседневная работа, «more» — реже нужное. */
  group: "main" | "more";
  /** Экраны раздела по порядку вкладок: [ключ, подпись вкладки]. */
  tabs: [SectionKey, string][];
};

export const HUBS: HubDef[] = [
  { key: "home", title: "Главная", short: "Главная", icon: "home", group: "main", tabs: [["today", "Мой день"], ["control", "Вся фирма"]] },
  { key: "requests", title: "Заявки", short: "Заявки", icon: "inbox", group: "main", tabs: [["requests", "Заявки"]] },
  { key: "field", title: "Выезды", short: "Выезды", icon: "route", group: "main", tabs: [["city", "По городу"], ["trips", "Командировки"], ["procurements", "Закупки"], ["all-trips", "Все"]] },
  { key: "intake", title: "Приёмки", short: "Приёмки", icon: "box", group: "main", tabs: [["intake", "Приёмки"]] },
  { key: "journal", title: "Журнал", short: "Журнал", icon: "doc", group: "main", tabs: [["journal", "Протоколы"]] },
  { key: "team", title: "Команда", short: "Команда", icon: "users", group: "more", tabs: [["tasks", "Задачи"], ["availability", "График"], ["staff", "Сотрудники"]] },
  { key: "mail", title: "Почта", short: "Почта", icon: "mail", group: "more", tabs: [["mail", "Почта"]] },
  { key: "reference", title: "Справочники", short: "Справочники", icon: "book", group: "more", tabs: [["si-types", "Типы СИ"], ["si-templates", "Шаблоны поверки"], ["att-templates", "Шаблоны аттестации"]] },
  { key: "assistant", title: "Ассистент", short: "Ассистент", icon: "sparkle", group: "more", tabs: [["assistant", "Ассистент"]] },
];

export const HUB_OF = new Map<SectionKey, HubDef>(HUBS.flatMap((hub) => hub.tabs.map(([key]) => [key, hub] as const)));

/** Видимые вкладки раздела для этой роли. */
export const hubTabs = (hub: HubDef, access: Access) =>
  hub.tabs.filter(([key]) => {
    const section = SECTION_BY_KEY.get(key);
    return !!section && isVisible(section, access);
  });

/** Старые адреса → новые ключи (ссылки в закладках и в коде старых экранов). */
export const HASH_ALIASES: Record<string, SectionKey> = {
  "field-work": "intake",
  "protocol-templates": "si-templates",
  attestations: "att-templates",
};

export const isVisible = (section: SectionDef, access: Access) => (section.visible ?? all)(access);

/** Четыре раздела в таб-баре телефона — по роли; остальное под «Ещё». */
export function phoneHubs(access: Access): HubKey[] {
  if (access.isManager) return ["home", "requests", "field", "intake"];
  return ["home", "field", "intake", "journal"];
}

/** Куда попадает человек без раздела в адресе. */
export const homeFor = (access: Access): SectionKey => (access.isControl ? "control" : "today");
