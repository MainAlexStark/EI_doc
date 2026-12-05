import { Fragment, useCallback, useEffect, useState } from "react";
import {
  approveVerificationTemplate,
  deleteVerificationTemplate,
  downloadTemplatePreview,
  fetchVerificationTemplate,
  fetchVerificationTemplates,
  type VerificationTemplate,
} from "../api";
import Icon from "../ui/Icon";
import { ListTable, rowLink } from "../ui/ListTable";
import { confirmDialog } from "../ui/Modal";
import toast from "../ui/Toast";
import { Alert, EmptyState, Spinner } from "../ui/controls";

/**
 * Шаблоны поверки СИ (всё, кроме счётчиков воды) — claude/templates.md.
 *
 * Шаблон составляет ассистент по методике поверки (карточка «Подтвердить» в чате), метролог
 * здесь сверяет его с методикой — параметры прибора, операции, точки, формулы, допуски,
 * пустой протокол — и подтверждает. Протокол по непроверенному шаблону не подписывается.
 */
export default function VerificationTemplates({ canReview }: { canReview: boolean }) {
  const [items, setItems] = useState<VerificationTemplate[]>([]);
  const [open, setOpen] = useState<VerificationTemplate | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setItems(await fetchVerificationTemplates(true));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось загрузить шаблоны");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (item: VerificationTemplate) => {
    if (open?.id === item.id) {
      setOpen(null);
      return;
    }
    try {
      setOpen(await fetchVerificationTemplate(item.id));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось открыть шаблон");
    }
  };

  const approve = async (item: VerificationTemplate) => {
    setBusy(true);
    setError("");
    try {
      setOpen(await approveVerificationTemplate(item.id));
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось подтвердить");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: VerificationTemplate) => {
    const ok = await confirmDialog({
      title: `Удалить шаблон «${item.title}»?`,
      text: "Проведённые поверки хранят свой снимок шаблона и не изменятся. Если по шаблону уже вносили " +
        "измерения, он не сотрётся, а выключится — история останется.",
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      const reply = await deleteVerificationTemplate(item.id);
      toast.success(reply?.archived ? "Шаблон выключен" : "Шаблон удалён", reply?.detail ? { description: reply.detail } : undefined);
      setOpen(null);
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось удалить шаблон");
    } finally {
      setBusy(false);
    }
  };

  const preview = (item: VerificationTemplate, fmt: "pdf" | "docx") =>
    downloadTemplatePreview(item.id, fmt).catch((exc) =>
      setError(exc instanceof Error ? exc.message : "Не удалось собрать протокол"),
    );

  return (
    <>
      <Alert tone="info">
        Шаблон — как поверять прибор и как выглядит протокол. Составляет ассистент («сделай шаблон протокола
        поверки для манометров ДМ»), проверяет метролог. Поверитель по шаблону вносит только показания.
      </Alert>
      {error && <Alert onClose={() => setError("")}>{error}</Alert>}
      {loading && <Spinner />}
      {!loading && items.length === 0 && (
        <EmptyState icon="layers" title="Шаблонов поверки пока нет">
          Попросите ассистента составить первый — например, для манометров или весов.
        </EmptyState>
      )}
      {items.length > 0 && (
      <ListTable label="Шаблоны поверки" className="vt-table">
        <thead>
          <tr>
            <th>Шаблон</th>
            <th className="hide-sm">Тип СИ · методика</th>
            <th className="hide-sm">Состояние</th>
            <th aria-hidden="true" />
          </tr>
        </thead>
        <tbody>
        {items.map((item) => (
          <Fragment key={item.id}>
          <tr {...rowLink(() => void toggle(item), item.is_active ? "" : "is-off")} aria-expanded={open?.id === item.id}>
            <td className="lt-main">
              <b>{item.title}</b>
              <div className="sub only-sm">{item.si_type_name || `все типы: ${item.family_name}`} · {item.needs_review ? "ждёт проверки" : "проверен"}</div>
            </td>
            <td className="hide-sm">
              {item.si_type_name || `все типы: ${item.family_name}`}
              <div className="sub">{item.plan.method}</div>
            </td>
            <td className="hide-sm">
              <div className="lt-pills">
                {item.needs_review ? <span className="pill warn">ждёт проверки</span> : <span className="pill ok">проверен</span>}
                {!item.is_active && <span className="pill muted">выключен</span>}
                {item.created_via_assistant && <span className="tag info"><Icon name="sparkle" size={11} /> ассистент</span>}
              </div>
            </td>
            <td className="actions-cell" onClick={(e) => e.stopPropagation()}>
              <div className="row-actions">
                {canReview && item.needs_review && (
                  <button type="button" className="primary sm" disabled={busy} onClick={() => void approve(item)}>
                    <Icon name="check" size={14} /><span className="hide-sm"> Всё верно</span>
                  </button>
                )}
                <button type="button" className="sm" onClick={() => void toggle(item)}>
                  {open?.id === item.id ? "Свернуть" : "Открыть"}
                </button>
              </div>
            </td>
          </tr>
            {open?.id === item.id && (
              <tr className="lt-detail"><td colSpan={4}>
              <div className="kv" style={{ margin: 0, background: "var(--surface)" }}>
                <div>
                  <span className="k">Параметры прибора</span>
                  <span className="v">
                    {open.plan.params.map((p) => `${p.label}${p.from_type ? " (из типа)" : " (вносит поверитель)"}`).join("; ") || "—"}
                  </span>
                </div>
                <div>
                  <span className="k">Операции</span>
                  <span className="v">{open.plan.operations.map((op) => op.label).join("; ")}</span>
                </div>
                <div>
                  <span className="k">Поверяемые точки</span>
                  <span className="v">{open.plan.modes.map((m) => m.label || m.setpoint).join("; ")}</span>
                </div>
                <div>
                  <span className="k">В каждой точке</span>
                  <span className="v">
                    {open.plan.points.map((p) => p.label).join("; ")} × {open.plan.repeats}
                  </span>
                </div>
                <div>
                  <span className="k">Характеристики</span>
                  <span className="v">{open.plan.characteristics.map((c) => `${c.label} (${c.text})`).join("; ")}</span>
                </div>
                <div>
                  <span className="k">Эталоны (из перечня)</span>
                  <span className="v">
                    {open.kits && open.kits.length > 0
                      ? open.kits.map((k) => `${k.scope || k.section}${k.employee_name ? ` (${k.employee_name})` : ""}`).join("; ")
                      : "не выбраны — поверитель отметит эталоны сам"}
                  </span>
                </div>
                {open.sources && open.sources.length > 0 && (
                  <div>
                    <span className="k">Источники</span>
                    <span className="v">{open.sources.join("; ")}</span>
                  </div>
                )}
                {open.note && (
                  <div>
                    <span className="k">Примечание</span>
                    <span className="v">{open.note}</span>
                  </div>
                )}
                <div className="actions">
                  <button type="button" className="sm" onClick={() => void preview(item, "pdf")}><Icon name="download" size={14} /> Пустой протокол PDF</button>
                  <button type="button" className="sm" onClick={() => void preview(item, "docx")}><Icon name="download" size={14} /> Word</button>
                  {canReview && (
                    <button type="button" className="sm ghost danger" disabled={busy} onClick={() => void remove(item)}>
                      <Icon name="trash" size={14} /> Удалить
                    </button>
                  )}
                </div>
              </div>
              </td></tr>
            )}
          </Fragment>
        ))}
        </tbody>
      </ListTable>
      )}
    </>
  );
}
