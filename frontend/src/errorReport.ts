// Ошибки браузера — на сервер, в журнал backend (а с SENTRY_DSN — в мониторинг),
// см. backend/apps/core/client_errors.py. Без этого падение экрана у поверителя
// в поле видно только по его звонку.
//
// sendBeacon: не ждёт ответа, не теряется при закрытии вкладки и не требует
// токена — ошибка может случиться и на экране входа. Кто пользователь, не шлём;
// адрес страницы — без query и hash (там бывают токены и поиск по ФИО).

const ENDPOINT = "/api/core/client-errors/";
const MAX_PER_PAGE = 5;
// Шум, который ничего не говорит о нашем коде.
const IGNORED = [/ResizeObserver loop/i, /^Script error\.?$/i];

const sent = new Set<string>();

function pageUrl(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

export function reportError(error: unknown, source = "error"): void {
  try {
    const err = error instanceof Error ? error : null;
    const message = err ? `${err.name}: ${err.message}` : String(error ?? "неизвестная ошибка");
    if (IGNORED.some((re) => re.test(message))) return;
    const key = `${source}|${message}`;
    if (sent.has(key) || sent.size >= MAX_PER_PAGE) return;
    sent.add(key);
    const body = JSON.stringify({
      message: message.slice(0, 2000),
      stack: (err?.stack ?? "").slice(0, 8000),
      url: pageUrl(),
      source,
    });
    const blob = new Blob([body], { type: "application/json" });
    if (navigator.sendBeacon?.(ENDPOINT, blob)) return;
    void fetch(ENDPOINT, { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(
      () => undefined,
    );
  } catch {
    // Отчёт об ошибке не должен сам ронять страницу.
  }
}

export function installErrorReporting(): void {
  window.addEventListener("error", (event) => reportError(event.error ?? event.message, "error"));
  window.addEventListener("unhandledrejection", (event) => reportError(event.reason, "unhandledrejection"));
}
