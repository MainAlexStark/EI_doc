import { Component, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchMe, fetchRequests, fetchSiTypes, isAuthenticated, logout, type Me } from "./api";
import Login, { hasResetToken } from "./components/Login";
import Profile from "./components/Profile";
import { isControlRole } from "./dispatchApi";
import { registerDefaultSources } from "./modes/commandSources";
import { countProgramsForReview } from "./modes/att-templates/api";
import { registerTemplateSources } from "./modes/si-templates/commands";
import { countTemplatesForReview } from "./modes/si-templates/api";
import { HASH_ALIASES, HUBS, HUB_OF, SECTIONS, SECTION_BY_KEY, SITE_URL, homeFor, hubTabs, isVisible, phoneHubs, type HubDef } from "./modes/registry";
import type { Access, GoOptions, ModeProps, SectionKey } from "./modes/types";
import { CommandPalette, openCommandPalette, useCommands, type CommandItem } from "./ui/CommandPalette";
import { EmptyState } from "./ui/EmptyState";
import { HotkeyHelp, useHotkey } from "./ui/Hotkeys";
import Icon from "./ui/Icon";
import Kbd from "./ui/Kbd";
import { DialogHost } from "./ui/Modal";
import { Sheet } from "./ui/Sheet";
import { SkeletonList } from "./ui/Skeleton";
import { Toaster } from "./ui/Toast";
import { PageActionsContext } from "./ui/controls";
import { usePersistent } from "./ui/hooks";
import { emitModeAction } from "./ui/modeActions";
import { withViewTransition } from "./ui/transition";
import { reportError } from "./errorReport";

/* Оболочка v2 (docs/rebuild.md, 21.11.2026): навигация по РЕЖИМАМ работы.
 * Режимы, их права, иконки, клавиши и главные действия — в modes/registry.ts;
 * здесь только каркас: боковая панель, шапка, таб-бар телефона, палитра, клавиши.
 * Раздел хранится в адресе (#/intake, #/si-templates/12) — переживает перезагрузку,
 * работает «Назад». Старые адреса (#/field-work…) перенаправляются. */

const REVIEWER_ROLES = new Set(["owner", "head", "metrologist"]);
const isManagerRole = (role: string | undefined) => !!role && role !== "verifier";

const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";

/** «Стариков Сергей Владимирович» → «Стариков С. В.» */
const shortName = (name: string) => {
  const [last, ...rest] = name.split(/\s+/).filter(Boolean);
  if (!last || rest.length === 0) return name;
  return `${last} ${rest.map((part) => `${part[0]}.`).join(" ")}`;
};

export const todayLine = () => {
  const text = new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

type Route = { key: SectionKey | null; sub: string };

function readHash(): Route {
  const [raw = "", ...rest] = window.location.hash.replace(/^#\/?/, "").split("/");
  const aliased = HASH_ALIASES[raw];
  if (aliased) {
    // старый адрес — тихо переписываем, хвост (#/protocol-templates/12) сохраняем
    window.history.replaceState(null, "", `#/${[aliased, ...rest].join("/")}`);
    return { key: aliased, sub: rest.join("/") };
  }
  const section = SECTION_BY_KEY.get(raw as SectionKey);
  return section && section.key !== "site" ? { key: section.key as SectionKey, sub: rest.join("/") } : { key: null, sub: "" };
}

export default function App() {
  // Ссылка «Сброс пароля» при уже открытом кабинете: выходим на этом устройстве
  // и показываем форму нового пароля — иначе токен из письма молча пропал бы.
  const [authenticated, setAuthenticated] = useState(() => {
    if (hasResetToken() && isAuthenticated()) logout();
    return isAuthenticated();
  });
  const [route, setRoute] = useState<Route>(readHash);
  const [me, setMe] = useState<Me | null>(null);
  const [counts, setCounts] = useState<Partial<Record<SectionKey, number>>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // «Профиль и пароль»; #/profile — ссылка из писем («какие письма приходят — в профиле»).
  const [profileOpen, setProfileOpen] = useState(() => window.location.hash.replace(/^#\/?/, "") === "profile");
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const [sidebar, setSidebar] = usePersistent<"full" | "mini">("ei_doc_sidebar", "full", ["full", "mini"]);
  const [theme, setTheme] = usePersistent<"auto" | "light" | "dark">("ei_doc_theme", "auto", ["auto", "light", "dark"]);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLElement>(null);

  // Тема — только кабинет; публичные страницы не трогаем (см. styles.css).
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.app = "cabinet";
    if (theme === "auto") delete root.dataset.theme;
    else root.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (!authenticated) {
      setMe(null);
      return;
    }
    void fetchMe().then(setMe).catch(() => setMe(null));
  }, [authenticated]);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash.replace(/^#\/?/, "") === "profile") setProfileOpen(true);
      withViewTransition(() => setRoute(readHash()));
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("popstate", onHash);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("popstate", onHash);
    };
  }, []);

  const access: Access = useMemo(
    () => ({
      role: me?.role,
      isManager: isManagerRole(me?.role),
      isControl: isControlRole(me?.role),
      isReviewer: !!me && REVIEWER_ROLES.has(me.role),
    }),
    [me],
  );
  const home = homeFor(access);
  const visibleSections = useMemo(() => SECTIONS.filter((section) => isVisible(section, access)), [access]);
  const current: SectionKey = route.key ?? home;
  const currentDef = SECTION_BY_KEY.get(current)!;

  // Пока профиль не пришёл, права неизвестны — ничего не перенаправляем.
  // Пришёл: нет раздела в адресе — домой; раздел не по роли — тоже домой.
  useEffect(() => {
    if (!me) return;
    if (!isVisible(currentDef, access)) {
      window.history.replaceState(null, "", `#/${home}`);
      setRoute({ key: home, sub: "" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me]);

  // Раздел помнит последнюю вкладку: «Выезды» открываются там, где работали.
  useEffect(() => {
    const hub = HUB_OF.get(current);
    if (!hub || hub.tabs.length < 2) return;
    try {
      localStorage.setItem(`ei_doc_hub_${hub.key}`, current);
    } catch {
      /* приватный режим */
    }
  }, [current]);

  const refreshCounts = useCallback(() => {
    if (!me) return;
    const next: Partial<Record<SectionKey, number>> = {};
    const jobs: Promise<unknown>[] = [];
    if (isManagerRole(me.role)) {
      // «Новые» во входящих — это new + routed (исполнитель подобран, но не подтверждён), как в modes/requests/util.ts.
      jobs.push(
        Promise.all([fetchRequests({ status: "new" }), fetchRequests({ status: "routed" })])
          .then(([fresh, routed]) => (next.requests = fresh.length + routed.length))
          .catch(() => undefined),
      );
    }
    if (["owner", "head", "manager"].includes(me.role)) {
      // Непрочитанные во «Входящих» почты фирмы (apps.mailbox); почта не подключена — счётчика нет.
      jobs.push(
        import("./modes/mail/api")
          .then(({ fetchMailStatus }) => fetchMailStatus())
          .then((s) => (next.mail = s.enabled ? s.unread : 0))
          .catch(() => undefined),
      );
    }
    if (REVIEWER_ROLES.has(me.role)) {
      jobs.push(fetchSiTypes({ needs_review: true }).then((list) => (next["si-types"] = list.length)).catch(() => undefined));
      // Шаблоны поверки и аттестации, ждущие метролога.
      jobs.push(countTemplatesForReview().then((n) => (next["si-templates"] = n)).catch(() => undefined));
      jobs.push(countProgramsForReview().then((n) => (next["att-templates"] = n)).catch(() => undefined));
    }
    void Promise.all(jobs).then(() => setCounts(next));
  }, [me]);

  useEffect(() => {
    refreshCounts();
    const timer = window.setInterval(refreshCounts, 120_000);
    return () => window.clearInterval(timer);
  }, [refreshCounts, current]);

  // Высота шапки — для разделов во всю высоту окна (календарь, заявки, ассистент).
  useLayoutEffect(() => {
    const head = headRef.current;
    const workspace = workspaceRef.current;
    if (!head || !workspace) return;
    const apply = () => workspace.style.setProperty("--head-top", `${head.getBoundingClientRect().height}px`);
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(head);
    return () => observer.disconnect();
  }, [authenticated, current]);

  /** Перейти в режим/раздел. trip — сразу открыть командировку; action — попросить режим что-то сделать. */
  const go = useCallback(
    (target: string, options: GoOptions = {}) => {
      const key = (HASH_ALIASES[target] ?? target) as SectionKey | "site";
      if (key === "site") {
        window.open(SITE_URL, "_blank", "noopener");
        return;
      }
      const def = SECTION_BY_KEY.get(key);
      if (!def) return;
      if (options.trip) {
        try {
          sessionStorage.setItem("ei_doc_trips_view", JSON.stringify({ kind: "trip", id: options.trip }));
        } catch {
          /* не страшно */
        }
      }
      setMoreOpen(false);
      setMenuOpen(false);
      const sub = options.sub ?? "";
      const hash = `#/${[key, sub].filter(Boolean).join("/")}`;
      const changed = key !== route.key || sub !== route.sub || !!options.trip;
      if (changed) {
        if (window.location.hash !== hash) window.history.pushState(null, "", hash);
        withViewTransition(() => setRoute({ key, sub }));
        window.scrollTo({ top: 0 });
      }
      if (options.action) emitModeAction(key, options.action, options.payload);
    },
    [route],
  );

  const signOut = useCallback(() => {
    logout();
    setMenuOpen(false);
    setMoreOpen(false);
    setAuthenticated(false);
  }, []);

  const primary = currentDef.primary && (currentDef.primary.visible ?? (() => true))(access) ? currentDef.primary : null;
  const runPrimary = () => primary && emitModeAction(current, primary.action);

  // --- клавиши ------------------------------------------------------------
  const visibleHubs = useMemo(() => HUBS.filter((hub) => hubTabs(hub, access).length > 0), [access]);
  const openHub = useCallback(
    (hub: HubDef) => {
      const tabs = hubTabs(hub, access);
      let last: string | null = null;
      try {
        last = localStorage.getItem(`ei_doc_hub_${hub.key}`);
      } catch {
        /* приватный режим */
      }
      const target = tabs.find(([key]) => key === last)?.[0] ?? (hub.key === "home" ? home : tabs[0]?.[0]);
      if (target) go(target);
    },
    [access, go, home],
  );
  useHotkey(
    visibleHubs.slice(0, 9).map((_, index) => String(index + 1)),
    (event) => {
      const digit = Number(event.code.startsWith("Digit") ? event.code.slice(5) : event.key);
      const hub = visibleHubs[digit - 1];
      if (hub) openHub(hub);
    },
    { enabled: authenticated, description: "Разделы 1…9", group: "Переходы" },
  );
  useHotkey("n", runPrimary, {
    enabled: authenticated && !!primary,
    description: primary ? `${primary.label} — новое в текущем режиме` : undefined,
    group: "Действия",
  });
  useHotkey("?", () => setHelpOpen((open) => !open), { enabled: authenticated, description: "Подсказка по клавишам", group: "Общее" });
  useHotkey("escape", () => setHelpOpen(false), { enabled: helpOpen, description: "Закрыть окно", group: "Общее", global: true, preventDefault: false });

  // --- палитра команд -----------------------------------------------------
  const commands: CommandItem[] = useMemo(() => {
    if (!authenticated) return [];
    const nav = visibleSections.map((section) => ({
      id: `go:${section.key}`,
      title: section.key === "site" ? "Открыть сайт фирмы" : section.title,
      subtitle: section.description,
      icon: section.icon,
      group: "Перейти",
      keywords: section.keywords,
      run: () => go(section.key),
    }));
    const action = (id: string, title: string, mode: SectionKey, act: string, icon: CommandItem["icon"], keywords = ""): CommandItem => ({
      id, title, icon, group: "Действия", keywords, run: () => go(mode, { action: act }),
    });
    const actions: CommandItem[] = [
      action("act:intake", "Новая приёмка", "intake", "new", "box", "приём принесли приборы коробка акт"),
      action("act:visit", "Новая запись клиента на выезд", "city", "new-visit", "phone", "заявка звонок запись адрес"),
      action("act:trip", "Новая командировка", "trips", "new-trip", "car", "поездка выезд район"),
      ...(access.isManager ? [action("act:procurement", "Новая закупка", "procurements", "new-procurement", "contract", "контракт 44 223")] : []),
      { id: "act:keys", title: "Клавиши", subtitle: "Все сочетания", icon: "keyboard", group: "Действия", hint: "?", run: () => setHelpOpen(true) },
      {
        id: "act:theme", title: theme === "dark" ? "Светлая тема" : "Тёмная тема", icon: theme === "dark" ? "sun" : "moon", group: "Действия",
        keywords: "тема оформление ночь", run: () => setTheme(theme === "dark" ? "light" : "dark"),
      },
      { id: "act:profile", title: "Профиль и пароль", subtitle: "Сменить пароль, какие письма приходят", icon: "lock", group: "Действия", keywords: "пароль сменить почта уведомления письма профиль", run: () => setProfileOpen(true) },
      { id: "act:logout", title: "Выйти", icon: "logout", group: "Действия", keywords: "выход сменить пользователя", run: signOut },
    ];
    return [...nav, ...actions];
  }, [authenticated, visibleSections, access.isManager, go, theme, setTheme, signOut]);
  useCommands("shell", commands, [commands]);

  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (!me) return;
    return registerDefaultSources((key, options) => goRef.current(key, options), access);
  }, [me, access]);
  // Типы СИ, шаблоны поверки и аттестации — в палитре команд (modes/si-templates/commands.ts).
  useEffect(() => {
    if (!me) return;
    return registerTemplateSources((key, options) => goRef.current(key, options), access);
  }, [me, access]);

  if (!authenticated) return <Login onSuccess={() => setAuthenticated(true)} />;

  const displayName = me?.employee?.full_name ?? me?.email ?? "";
  const roleName = me?.role_display ?? "";
  const mini = sidebar === "mini";

  const subtitles: Partial<Record<SectionKey, string>> = {
    control: `${todayLine()} · работа всех сотрудников`,
    city: `${todayLine()} · ${currentDef.description}`,
    journal: access.isManager ? "Протоколы всех поверителей" : "Мои протоколы",
  };
  const subtitle = subtitles[current] ?? currentDef.description;
  const flush = !!currentDef.flush;
  const ModeComponent = currentDef.component;
  const modeProps: ModeProps = { me, isManager: access.isManager, isControl: access.isControl, isReviewer: access.isReviewer, go, refreshCounts };

  const currentHub = HUB_OF.get(current) ?? HUBS[0];
  const tabsHere = hubTabs(currentHub, access);
  const hubCount = (hub: HubDef) => hubTabs(hub, access).reduce((sum, [key]) => sum + (counts[key] ?? 0), 0);
  const attention = (hub: HubDef) => hub.key === "requests" || hub.key === "mail";

  const hubDigit = (hub: HubDef) => {
    const index = visibleHubs.indexOf(hub);
    return index >= 0 && index < 9 ? index + 1 : null;
  };
  const hubItem = (hub: HubDef, variant: "side" | "sheet" = "side") => {
    const count = hubCount(hub);
    const active = hub.key === currentHub.key;
    return (
      <button
        type="button"
        key={hub.key}
        className={`side-item ${active ? "active" : ""}`}
        aria-current={active ? "page" : undefined}
        title={variant === "side" ? `${hub.title}${hubDigit(hub) ? ` — клавиша ${hubDigit(hub)}` : ""}` : undefined}
        onClick={() => openHub(hub)}
      >
        <Icon name={hub.icon} />
        <span className="label">{hub.title}</span>
        {count > 0 && <span className={`count ${attention(hub) ? "badge" : ""}`}>{count}</span>}
      </button>
    );
  };

  const mainHubs = visibleHubs.filter((hub) => hub.group === "main");
  const moreHubs = visibleHubs.filter((hub) => hub.group === "more");
  const phoneKeys = phoneHubs(access).filter((key) => visibleHubs.some((hub) => hub.key === key));
  const phoneMain = phoneKeys.map((key) => visibleHubs.find((hub) => hub.key === key)!);
  const phoneMore = visibleHubs.filter((hub) => !phoneKeys.includes(hub.key));
  const moreActive = phoneMore.some((hub) => hub.key === currentHub.key);
  const moreCount = phoneMore.reduce((sum, hub) => sum + hubCount(hub), 0);

  return (
    <PageActionsContext.Provider value={actionsSlot}>
      <div className={`app v3 ${mini ? "side-mini" : ""}`} data-section={current} data-hub={currentHub.key}>
        <a className="skip-link" href="#main">К содержимому</a>
        <nav className="sidebar" aria-label="Разделы">
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">ЕИ</div>
            <div className="brand-name">
              EI_doc
              <small>Единица Измерения</small>
            </div>
            <button
              type="button"
              className="icon-btn sm side-toggle"
              onClick={() => setSidebar(mini ? "full" : "mini")}
              aria-label={mini ? "Развернуть панель" : "Свернуть панель до иконок"}
              title={mini ? "Развернуть панель" : "Свернуть панель"}
            >
              <Icon name={mini ? "expand" : "collapse"} size={16} />
            </button>
          </div>

          <button type="button" className="side-search" onClick={() => openCommandPalette()} title="Поиск по всему: номер, адрес, заказчик — Ctrl+K">
            <Icon name="search" size={16} />
            <span className="label">Поиск</span>
            <Kbd keys="mod+k" className="kbd-hint" />
          </button>

          <div className="side-list">{mainHubs.map((hub) => hubItem(hub))}</div>
          {moreHubs.length > 0 && <div className="side-sep" role="separator" />}
          <div className="side-list">{moreHubs.map((hub) => hubItem(hub))}</div>
          <div className="spacer" />
          {displayName && (
            <div className="side-me">
              <button
                type="button"
                className="side-me-btn"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                title={mini ? displayName : undefined}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <span className="avatar">{initials(displayName)}</span>
                <span className="who">
                  <b title={displayName}>{shortName(displayName)}</b>
                  <span>{roleName}</span>
                </span>
                <Icon name="chevronDown" size={14} />
              </button>
              {menuOpen && (
                <AccountMenu
                  name={displayName}
                  email={me?.email ?? ""}
                  theme={theme}
                  onTheme={setTheme}
                  onHelp={() => {
                    setMenuOpen(false);
                    setHelpOpen(true);
                  }}
                  onProfile={() => {
                    setMenuOpen(false);
                    setProfileOpen(true);
                  }}
                  onClose={() => setMenuOpen(false)}
                  onSignOut={signOut}
                />
              )}
            </div>
          )}
        </nav>

        <div className="workspace" ref={workspaceRef}>
          <header className={`page-head v3 ${flush ? "compact" : ""} ${current === "today" && tabsHere.length < 2 ? "is-today" : ""}`} ref={headRef}>
            <div className="titles">
              <h1>{tabsHere.length > 1 ? currentHub.title : currentDef.title}</h1>
              {tabsHere.length > 1 ? (
                <div className="hub-tabs" role="tablist" aria-label={currentHub.title}>
                  {tabsHere.map(([key, label]) => {
                    const count = counts[key];
                    return (
                      <button
                        type="button"
                        role="tab"
                        key={key}
                        aria-selected={key === current}
                        className={key === current ? "active" : ""}
                        onClick={() => go(key)}
                      >
                        {label}
                        {count ? <span className="hub-tab-count">{count}</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : (
                subtitle && <div className="subtitle">{subtitle}</div>
              )}
            </div>
            <div className="page-actions" ref={setActionsSlot} />
            <button type="button" className="icon-btn phone-only head-search" onClick={() => openCommandPalette()} aria-label="Поиск">
              <Icon name="search" size={20} />
            </button>
          </header>

          <main id="main" className={flush ? "flush" : ""} tabIndex={-1}>
            <ModeBoundary key={current} onHome={() => go(home)}>
              <Suspense fallback={<div className="mode-loading"><SkeletonList rows={5} /></div>}>
                {ModeComponent && <ModeComponent {...modeProps} />}
              </Suspense>
            </ModeBoundary>
          </main>
        </div>

        {primary && (
          <button type="button" className="mode-fab phone-only" onClick={runPrimary}>
            <Icon name={primary.icon} size={20} />
            {primary.label}
          </button>
        )}

        <Sheet open={moreOpen} onClose={() => setMoreOpen(false)} side="bottom" size="sm" className="more-panel" title="Ещё">
          <div className="more-list">
            {phoneMore.map((hub) => hubItem(hub, "sheet"))}
            <div className="menu-sep" />
            <a className="side-item" href={SITE_URL} target="_blank" rel="noopener">
              <Icon name="globe" />
              <span className="label">Сайт фирмы</span>
              <Icon name="arrowUpRight" size={14} className="side-ext" />
            </a>
            {displayName && (
              <button type="button" className="side-item" onClick={() => { setMoreOpen(false); setProfileOpen(true); }}>
                <Icon name="lock" />
                <span className="label">Профиль и пароль</span>
              </button>
            )}
            {displayName && (
              <button type="button" className="side-item" onClick={signOut}>
                <Icon name="logout" />
                <span className="label">Выйти · {shortName(displayName)}</span>
              </button>
            )}
          </div>
        </Sheet>

        <nav className="tabbar" aria-label="Главные разделы">
          <div className="tabs glass">
            {phoneMain.map((hub) => {
              const count = hubCount(hub);
              const active = currentHub.key === hub.key && !moreOpen;
              return (
                <button
                  type="button"
                  key={hub.key}
                  className={`tab ${active ? "active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => openHub(hub)}
                >
                  <span className="tab-icon">
                    <Icon name={hub.icon} size={22} />
                    {count ? <span className="tab-badge">{count}</span> : null}
                  </span>
                  {hub.short}
                </button>
              );
            })}
            <button
              type="button"
              className={`tab ${moreActive || moreOpen ? "active" : ""}`}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              <span className="tab-icon">
                <Icon name="more" size={22} />
                {moreCount > 0 && <span className="tab-badge">{moreCount}</span>}
              </span>
              Ещё
            </button>
          </div>
        </nav>

        <CommandPalette />
        <HotkeyHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
        <Profile
          open={profileOpen}
          onClose={() => {
            setProfileOpen(false);
            if (window.location.hash.replace(/^#\/?/, "") === "profile") window.history.replaceState(null, "", "#/");
          }}
          name={displayName}
          email={me?.email ?? ""}
        />
        <Toaster />
        <DialogHost />
      </div>
    </PageActionsContext.Provider>
  );
}

/** Режим не загрузился (нет связи, обновили бандл) или упал — сказать, что делать, а не белый экран. */
class ModeBoundary extends Component<{ children: ReactNode; onHome: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    reportError(error, "react");
  }
  render() {
    if (!this.state.error) return this.props.children;
    const chunk = /dynamically imported module|Failed to fetch|Loading chunk/i.test(this.state.error.message);
    return (
      <EmptyState
        tone="error"
        title={chunk ? "Раздел не загрузился" : "В разделе что-то сломалось"}
        action={{ label: "Обновить страницу", icon: "refresh", onClick: () => window.location.reload() }}
        secondary={{ label: "На главную", icon: "home", onClick: this.props.onHome }}
      >
        {chunk
          ? "Похоже, пропала связь или вышла новая версия. Обновите страницу — несохранённые на телефоне поверки останутся в очереди."
          : "Обновите страницу. Если повторится — сообщите, что нажимали перед этим."}
      </EmptyState>
    );
  }
}

function AccountMenu({
  name, email, theme, onTheme, onHelp, onProfile, onClose, onSignOut,
}: {
  name: string;
  email: string;
  theme: "auto" | "light" | "dark";
  onTheme: (theme: "auto" | "light" | "dark") => void;
  onHelp: () => void;
  onProfile: () => void;
  onClose: () => void;
  onSignOut: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.parentElement?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);
  const themes = [
    { value: "auto" as const, label: "Как в системе" },
    { value: "light" as const, label: "Светлая" },
    { value: "dark" as const, label: "Тёмная" },
  ];
  return (
    <div className="menu account-menu" ref={ref} role="menu">
      <div className="menu-head">
        <b>{name}</b>
        {email}
      </div>
      <div className="menu-sep" />
      <div className="menu-label">Тема</div>
      <div className="theme-pick" role="group" aria-label="Тема">
        {themes.map((item) => (
          <button
            type="button"
            key={item.value}
            className={theme === item.value ? "active" : ""}
            aria-pressed={theme === item.value}
            onClick={() => onTheme(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="menu-sep" />
      <a className="menu-item" role="menuitem" href={SITE_URL} target="_blank" rel="noopener" onClick={onClose}>
        <Icon name="globe" size={16} />
        Сайт фирмы
        <Icon name="arrowUpRight" size={14} className="menu-kbd" />
      </a>
      <button type="button" className="menu-item" role="menuitem" onClick={onProfile}>
        <Icon name="lock" size={16} />
        Профиль и пароль
      </button>
      <button type="button" className="menu-item" role="menuitem" onClick={onHelp}>
        <Icon name="keyboard" size={16} />
        Клавиши
        <Kbd className="menu-kbd">?</Kbd>
      </button>
      <button type="button" className="menu-item" role="menuitem" onClick={onSignOut}>
        <Icon name="logout" size={16} />
        Выйти
      </button>
    </div>
  );
}
