import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchFgisVerification,
  type FgisVerification,
  type OwnInstrumentHistory,
  deleteVerificationPhoto,
  downloadBlank,
  downloadVerificationProtocol,
  fetchVerificationPhotoUrl,
  fetchVerificationPhotos,
  fetchWorkOrderScans,
  fetchWorkOrders,
  deleteWorkOrder,
  setWorkOrderStatus,
  uploadScan,
  uploadVerificationPhoto,
  type FieldVerification,
  type LayoutsResponse,
  type Me,
  type MeasurementRowPayload,
  type MeasurementsPayload,
  type MeasurementsResult,
  type ScanUploadResult,
  type TemplateForVerification,
  type TemplateMeasurementsPayload,
  type VerificationPhoto,
  type WorkOrder,
} from "../api";
import Icon from "../ui/Icon";
import { ChevronCell, ListTable, rowLink } from "../ui/ListTable";
import { confirmDialog } from "../ui/Modal";
import { EmptyState, PageActions, Segmented, Spinner } from "../ui/controls";
import { useModeAction } from "../ui/modeActions";
import ScanReview from "./ScanReview";
import { OrderHeader, OrderLine, OrderModal, orderStage, orderTitle } from "./Orders";
import LabBoard from "./control/LabBoard";
import { isControlRole } from "../dispatchApi";
import SiTypeDocuments from "./FifDocuments";
import InstrumentHistory from "./InstrumentHistory";
import type { SiTypeDraft } from "./SiTypeForm";
import SiTypePicker, { type PickedType } from "./SiTypePicker";
import {
  addVerification,
  fixVerification,
  flush,
  isOnline,
  listVerifications,
  loadLayouts,
  loadTemplateInfo,
  outboxErrors,
  pendingCount,
  refreshSiTypeCache,
  refreshTemplateCache,
  removeOutboxItem,
  removeVerification,
  saveMeasurements,
  subscribe,
} from "../offline/sync";
import type { CachedVerification, OutboxItem } from "../offline/db";

/** Экран поверителя: наряд → счётчики по нему → измерения. Рассчитан на
 * телефон и на работу без связи (см. src/offline/sync.ts). Счётчики воды — своя
 * форма (apps.verification.calculators.water_meter), остальные СИ — форма по шаблону
 * поверки (apps.verification.templates, шаблон составляет ассистент).
 *
 * Устроен как три шага с крупными кнопками вместо одной длинной страницы:
 * сначала карточки нарядов, потом список счётчиков наряда, потом измерения
 * одного счётчика. Бумажный бланк для режимных объектов убран в
 * раскрывающийся блок — он нужен редко. */

function StatusBadge({ v }: { v: CachedVerification }) {
  if (v.sync_state === "pending") return <span className="pill warn">не отправлено</span>;
  if (v.needs_review) return <span className="pill warn">на сверку</span>;
  if (v.status === "ready") return <span className="pill ok">готова</span>;
  if (v.status === "accepted") return <span className="pill ok">принята</span>;
  return <span className="pill muted">нет измерений</span>;
}

function formatDate(value: string | null): string {
  if (!value) return "без даты";
  const date = new Date(value);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  if (date.toDateString() === today.toDateString()) return "сегодня";
  if (date.toDateString() === tomorrow.toDateString()) return "завтра";
  return date.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}

/** Фото конкретного СИ — табличка, повреждение, место установки и т. п.
 * В отличие от измерений это НЕ идёт в офлайн-очередь (см. models.py
 * VerificationPhoto): требует, чтобы поверка уже была на сервере, т. е.
 * server_id — до синхронизации кнопка просто объясняет, почему фото пока
 * приложить нельзя. */
function PhotosPanel({ verification }: { verification: CachedVerification }) {
  const serverId = verification.server_id;
  const [photos, setPhotos] = useState<VerificationPhoto[]>([]);
  const [urls, setUrls] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(async () => {
    if (serverId == null) return;
    try {
      setPhotos(await fetchVerificationPhotos(serverId));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось загрузить фото");
    }
  }, [serverId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const next: Record<number, string> = {};
      for (const photo of photos) {
        try {
          next[photo.id] = await fetchVerificationPhotoUrl(photo.id);
        } catch {
          /* одно неудачное фото не должно ломать остальные */
        }
      }
      if (!cancelled) setUrls(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [photos]);

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || serverId == null) return;
    setBusy(true);
    setError("");
    try {
      await uploadVerificationPhoto(serverId, file);
      await reload();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось загрузить фото");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (photoId: number) => {
    setBusy(true);
    setError("");
    try {
      await deleteVerificationPhoto(photoId);
      await reload();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось удалить фото");
    } finally {
      setBusy(false);
    }
  };

  if (serverId == null) {
    return (
      <div className="card">
        <h4>Фото прибора</h4>
        <p className="hint">Можно будет добавить, когда счётчик отправится на сервер — сейчас он ещё в очереди.</p>
      </div>
    );
  }

  return (
    <div className="card">
      <h4>Фото прибора</h4>
      {photos.length === 0 && <p className="sub">Пока фото нет — сфотографируйте табличку или повреждение, если нужно</p>}
      {photos.length > 0 && (
        <div className="photo-grid">
          {photos.map((photo) => (
            <div className="photo-thumb" key={photo.id}>
              {urls[photo.id] ? (
                <img src={urls[photo.id]} alt={photo.caption || "фото СИ"} />
              ) : (
                <span className="photo-thumb-empty"><span className="spinner sm" /></span>
              )}
              <button
                type="button"
                className="icon-btn"
                title="Удалить фото"
                aria-label="Удалить фото"
                onClick={() => void handleDelete(photo.id)}
                disabled={busy}
              >
                <Icon name="trash" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="big" onClick={() => fileInput.current?.click()} disabled={busy}>
        <Icon name="camera" />
        {busy ? "Загружаю…" : "Сфотографировать"}
      </button>
      <input
        ref={fileInput}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: "none" }}
        onChange={(event) => void handleUpload(event)}
      />
      {error && <div className="error">{error}</div>}
    </div>
  );
}

type PreviousVerification = {
  key: string;
  line: string;
  details: string[];
};

function ruDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleDateString("ru-RU") : "";
}

function AddInstrumentForm({
  workOrderId,
  onAdded,
  onCancel,
}: {
  workOrderId: number;
  onAdded: (v: CachedVerification) => void;
  onCancel: () => void;
}) {
  const [siType, setSiType] = useState<PickedType | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [serial, setSerial] = useState("");
  const [year, setYear] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Прошлая поверка, из которой подставлены поля (InstrumentHistory).
  const [previous, setPrevious] = useState<PreviousVerification | null>(null);
  // Чем открыть выбор типа, когда своего типа под прошлую поверку нет: поиск по номеру
  // Госреестра или сразу заведение типа из реестра. Смена key пересоздаёт SiTypePicker.
  const [typeSeed, setTypeSeed] = useState<{ key: number; query: string; draft: SiTypeDraft | null }>({
    key: 0, query: "", draft: null,
  });
  const pickRun = useRef(0);

  const pickOwn = (item: OwnInstrumentHistory) => {
    pickRun.current += 1;
    setSerial(item.serial_number);
    setYear(item.manufacture_year ? String(item.manufacture_year) : "");
    setSiType({ id: item.si_type.id, label: item.si_type.label, needs_review: item.si_type.needs_review });
    setPrevious({
      key: `own-${item.instrument_id}`,
      line: item.last ? `Прошлая поверка у нас — ${ruDate(item.last.verified_at)}` : "Прибор уже заведён у нас",
      details: [item.owner, item.site].filter(Boolean),
    });
    setError("");
  };

  const pickFgis = async (item: FgisVerification) => {
    const current = ++pickRun.current;
    const modification = item.modification || item.mit_notation;
    setSerial(item.mi_number);
    setError("");
    setPrevious({
      key: item.vri_id,
      line: `Прошлая поверка — ${ruDate(item.verification_date)}, ${item.org_title}`,
      details: item.valid_date ? [`действует до ${ruDate(item.valid_date)}`] : [],
    });
    if (item.si_type) {
      setSiType({ id: item.si_type.id, label: item.si_type.label, needs_review: item.si_type.needs_review });
    } else {
      // Своего типа с такой модификацией нет: показываем поиск по номеру Госреестра —
      // там и наши типы с этим номером, и карточка из реестра.
      setSiType(null);
      setTypeSeed((seed) => ({ key: seed.key + 1, query: item.mit_number, draft: null }));
    }
    // Год выпуска, владелец и методика есть только в карточке поверки.
    try {
      const card = await fetchFgisVerification(item.vri_id);
      if (current !== pickRun.current) return;
      if (card.manufacture_year) setYear(String(card.manufacture_year));
      setPrevious((prev) =>
        prev && prev.key === item.vri_id
          ? {
              ...prev,
              details: [
                ...prev.details,
                card.method && `методика ${card.method}`,
                card.owner && `владелец: ${card.owner}`,
                card.additional_info,
              ].filter(Boolean) as string[],
            }
          : prev,
      );
      if (!item.si_type && item.candidates.length === 0 && card.mit_uuid) {
        // У нас нет ни одного типа по этому номеру — сразу открываем заведение из Госреестра.
        setTypeSeed((seed) => ({
          key: seed.key + 1,
          query: item.mit_number,
          draft: { name: modification, registry_number: item.mit_number, fif_uuid: card.mit_uuid, query: modification },
        }));
      }
    } catch {
      // Карточка не открылась — год выпуска поверитель впишет сам.
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serial.trim()) {
      setError("Впишите заводской номер");
      return;
    }
    if (!siType) {
      setError("Выберите тип счётчика");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await addVerification(workOrderId, {
        si_type_id: siType.id,
        serial_number: serial.trim(),
        manufacture_year: year ? Number(year) : null,
      });
      onAdded(created);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось добавить счётчик");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>Новый прибор</h3>
      <div className="field-row">
        <div className="field">
          <label htmlFor="fw-serial">Заводской номер<span className="req">*</span></label>
          <input
            id="fw-serial"
            className="big-input"
            value={serial}
            onChange={(event) => {
              setSerial(event.target.value);
              setPrevious(null);
            }}
            placeholder="с корпуса счётчика — найду прошлые поверки"
            autoComplete="off"
            autoFocus
          />
        </div>
        <div className="field" style={{ maxWidth: 160 }}>
          <label htmlFor="fw-year">Год выпуска</label>
          <input
            id="fw-year"
            className="big-input"
            inputMode="numeric"
            value={year}
            onChange={(event) => setYear(event.target.value.replace(/\D/g, "").slice(0, 4))}
            placeholder="если есть"
          />
        </div>
      </div>

      {previous && (
        <p className="hint ok">
          Подставлено из прошлой поверки. {previous.line}
          {previous.details.length > 0 && <span className="sub" style={{ display: "block" }}>{previous.details.join(" · ")}</span>}
        </p>
      )}
      {!drafting && (
        <InstrumentHistory
          serial={serial}
          pickedKey={previous?.key ?? null}
          onPickOwn={pickOwn}
          onPickFgis={(item) => void pickFgis(item)}
        />
      )}

      <SiTypePicker
        key={typeSeed.key}
        value={siType}
        onChange={setSiType}
        initialQuery={typeSeed.query}
        initialDraft={typeSeed.draft}
        inputId="fw-si-type"
        manufactureYear={year}
        onDraftChange={setDrafting}
      />

      {!drafting && (
        <div className="actions">
          {siType && (
            <button className="primary big" type="submit" disabled={busy}>
              {busy ? "Добавляю…" : "Добавить и перейти к измерениям"}
            </button>
          )}
          <button type="button" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </form>
  );
}

/** Исправить прибор: ошиблись типом (одинаковые названия у разных изготовителей), номером или годом. */
function EditInstrumentForm({
  verification,
  onSaved,
  onCancel,
}: {
  verification: CachedVerification;
  onSaved: (v: CachedVerification) => void;
  onCancel: () => void;
}) {
  const [siType, setSiType] = useState<PickedType | null>({ id: verification.si_type_id, label: verification.si_type_name });
  const [serial, setSerial] = useState(verification.serial_number);
  const [year, setYear] = useState(verification.manufacture_year ? String(verification.manufacture_year) : "");
  const [drafting, setDrafting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const typeChanged = siType != null && siType.id !== verification.si_type_id;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!serial.trim()) return setError("Впишите заводской номер");
    if (!siType) return setError("Выберите тип");
    if (typeChanged && verification.status !== "draft") {
      const ok = await confirmDialog({
        title: "Сменить тип прибора?",
        text: "У другого типа своя форма и свой расчёт — введённые измерения сбросятся, их нужно будет внести заново.",
        ok: "Сменить тип",
      });
      if (!ok) return;
    }
    setBusy(true);
    setError("");
    try {
      onSaved(await fixVerification(verification, {
        ...(typeChanged ? { si_type_id: siType.id } : {}),
        serial_number: serial.trim(),
        manufacture_year: year ? Number(year) : null,
      }));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>Исправить прибор</h3>
      <div className="field-row">
        <div className="field">
          <label htmlFor="fx-serial">Заводской номер<span className="req">*</span></label>
          <input id="fx-serial" className="big-input" value={serial} autoComplete="off" autoFocus
                 onChange={(event) => setSerial(event.target.value)} />
        </div>
        <div className="field" style={{ maxWidth: 160 }}>
          <label htmlFor="fx-year">Год выпуска</label>
          <input id="fx-year" className="big-input" inputMode="numeric" value={year} placeholder="если есть"
                 onChange={(event) => setYear(event.target.value.replace(/\D/g, "").slice(0, 4))} />
        </div>
      </div>
      <SiTypePicker value={siType} onChange={setSiType} inputId="fx-si-type" manufactureYear={year} onDraftChange={setDrafting} />
      {typeChanged && verification.status !== "draft" && (
        <p className="hint warn-text">Измерения по прежнему типу сбросятся.</p>
      )}
      {!drafting && (
        <div className="actions">
          <button className="primary" type="submit" disabled={busy}>{busy ? "Сохраняю…" : "Сохранить"}</button>
          <button type="button" onClick={onCancel} disabled={busy}>Отмена</button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </form>
  );
}

type RowState = {
  flow_rate: string;
  volume_standard: string;
  reading_start: string;
  reading_end: string;
  pulses: string;
  volume_meter: string;
};

type VolumeMethod = "readings" | "pulses" | "direct";

const emptyRow = (): RowState => ({
  flow_rate: "", volume_standard: "", reading_start: "", reading_end: "", pulses: "", volume_meter: "",
});

const LAYOUT_LABELS: Record<string, string> = {
  compact3: "3 пролива (обычная)",
  extended9: "9 проливов (полная)",
};

function NumberInput({
  label,
  value,
  onChange,
  id,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  id: string;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} inputMode="decimal" className="big-input" value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function MeasurementForm({
  verification,
  layoutsInfo,
  onSaved,
}: {
  verification: CachedVerification;
  layoutsInfo: LayoutsResponse;
  onSaved: () => void;
}) {
  const layoutKeys = Object.keys(layoutsInfo.layouts);
  const [layout, setLayout] = useState(layoutKeys[0] ?? "");
  const [meterClass, setMeterClass] = useState(layoutsInfo.classes[0] ?? "В");
  const [pulseWeight, setPulseWeight] = useState("");
  const [unitType, setUnitType] = useState("");
  const [waterTemp, setWaterTemp] = useState("");
  const [method, setMethod] = useState<VolumeMethod>("readings");
  // Как в поверке по шаблону: по умолчанию поверитель отмечает годно/негодно по режимам,
  // а проливы подбирает сервер (apps.verification.synth_meter). Ручной ввод — запасной путь.
  const [entry, setEntry] = useState<"verdict" | "manual">("verdict");
  const [initialReading, setInitialReading] = useState("");
  const [verdicts, setVerdicts] = useState<Record<string, boolean>>({ min: true, transition: true, max: true });
  const [checks, setChecks] = useState<Record<string, boolean>>(
    Object.fromEntries(Object.keys(layoutsInfo.checks).map((key) => [key, true])),
  );
  const modes = layoutsInfo.layouts[layout] ?? [];
  // Режимы без повторов — в полной раскладке у каждого по три пролива, отметка одна на режим.
  const uniqueModes = modes.filter((m, i) => modes.findIndex((x) => x.mode === m.mode) === i);
  const [rows, setRows] = useState<RowState[]>(() => modes.map(() => emptyRow()));

  useEffect(() => {
    setRows(modes.map(() => emptyRow()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout]);

  const updateRow = (index: number, patch: Partial<RowState>) =>
    setRows((current) => {
      const next = current.map((row, idx) => (idx === index ? { ...row, ...patch } : row));
      // Показания в конце пролива — это показания в начале следующего:
      // подставляем, если поверитель туда ещё ничего не вписал.
      if (patch.reading_end !== undefined && next[index + 1]) {
        const following = next[index + 1];
        const previousEnd = current[index]?.reading_end ?? "";
        if (!following.reading_start || following.reading_start === previousEnd) {
          next[index + 1] = { ...following, reading_start: patch.reading_end };
        }
      }
      return next;
    });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<MeasurementsResult | null>(null);
  const [queuedNotice, setQueuedNotice] = useState(false);

  // Непригоден не по расчётной погрешности — осмотр, повреждение и т. п.
  // (тж. непроходимая механическая поломка, когда измерения вообще снять
  // нельзя). См. apps.verification.measurements.apply().
  const [manualUnsuitable, setManualUnsuitable] = useState(false);
  const [manualReason, setManualReason] = useState("");

  const volumeFilled = (row: RowState) =>
    method === "readings"
      ? Boolean(row.reading_start.trim() && row.reading_end.trim())
      : method === "pulses"
        ? Boolean(row.pulses.trim())
        : Boolean(row.volume_meter.trim());

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setResult(null);
    setQueuedNotice(false);

    if (entry === "verdict") {
      if (!manualUnsuitable && !initialReading.trim()) {
        setError("Укажите показания счётчика до поверки — с них начинается первый пролив");
        return;
      }
      if (manualUnsuitable && !manualReason.trim()) {
        setError("Укажите причину непригодности");
        return;
      }
      setBusy(true);
      try {
        const payload: MeasurementsPayload = {
          layout,
          meter_class: meterClass,
          checks,
          unit_type: unitType || undefined,
          water_temperature: waterTemp || undefined,
          manual_unsuitable: manualUnsuitable,
          manual_unsuitability_reason: manualUnsuitable ? manualReason.trim() : undefined,
          rows: [],
          // При ручной негодности (разбит и т. п.) проливы не нужны вовсе — показания до поверки
          // всё равно отправляем, если внесены: тогда проливы подставятся и попадут в протокол.
          verdicts:
            manualUnsuitable && !initialReading.trim()
              ? {}
              : Object.fromEntries(uniqueModes.map((m) => [m.mode, verdicts[m.mode] ?? true])),
          initial_reading: initialReading.trim() || undefined,
        };
        const outcome = await saveMeasurements(verification.client_id, payload);
        if (outcome.queued) setQueuedNotice(true);
        else setResult(outcome.result);
        onSaved();
      } catch (exc) {
        setError(exc instanceof Error ? exc.message : "Не удалось сохранить измерения");
      } finally {
        setBusy(false);
      }
      return;
    }

    const allRowsEmpty = rows.every((row) => !row.flow_rate.trim() && !row.volume_standard.trim());
    const incomplete = rows.findIndex(
      (row) => !(row.flow_rate.trim() && row.volume_standard.trim() && volumeFilled(row)),
    );
    if (incomplete >= 0 && !(manualUnsuitable && allRowsEmpty)) {
      setError(
        `Не заполнен пролив ${incomplete + 1}: нужны расход, объём по эталону и ` +
          (method === "readings" ? "показания счётчика в начале и в конце" : method === "pulses" ? "импульсы" : "объём по счётчику") +
          ". Если прибор физически не проверить — отметьте «Непригоден» ниже и оставьте проливы пустыми.",
      );
      return;
    }
    if (method === "pulses" && !pulseWeight.trim() && !(manualUnsuitable && allRowsEmpty)) {
      setError("Для подсчёта по импульсам укажите коэффициент K (литров на импульс)");
      return;
    }
    if (manualUnsuitable && !manualReason.trim()) {
      setError("Укажите причину непригодности");
      return;
    }

    setBusy(true);
    try {
      const payload: MeasurementsPayload = {
        layout,
        meter_class: meterClass,
        checks,
        pulse_weight: pulseWeight || undefined,
        unit_type: unitType || undefined,
        water_temperature: waterTemp || undefined,
        manual_unsuitable: manualUnsuitable,
        manual_unsuitability_reason: manualUnsuitable ? manualReason.trim() : undefined,
        rows:
          manualUnsuitable && allRowsEmpty
            ? []
            : rows.map((row): MeasurementRowPayload => {
                const built: MeasurementRowPayload = { flow_rate: row.flow_rate, volume_standard: row.volume_standard };
                if (method === "readings") {
                  built.reading_start = row.reading_start;
                  built.reading_end = row.reading_end;
                } else if (method === "pulses") {
                  built.pulses = Number(row.pulses);
                } else {
                  built.volume_meter = row.volume_meter;
                }
                return built;
              }),
      };
      const outcome = await saveMeasurements(verification.client_id, payload);
      if (outcome.queued) setQueuedNotice(true);
      else setResult(outcome.result);
      onSaved();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось сохранить измерения");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>Измерения</h3>

      <div className="seg-row">
        <div className="field">
          <label>Вода</label>
          <Segmented
            value={unitType}
            onChange={setUnitType}
            options={[
              { value: "х/в", label: "Холодная" },
              { value: "г/в", label: "Горячая" },
            ]}
          />
        </div>
        <div className="field">
          <label>Класс</label>
          <Segmented
            value={meterClass}
            onChange={setMeterClass}
            options={layoutsInfo.classes.map((item) => ({ value: item, label: item }))}
          />
        </div>
        {layoutKeys.length > 1 && (
          <div className="field">
            <label>Сколько проливов</label>
            <Segmented
              value={layout}
              onChange={setLayout}
              options={layoutKeys.map((key) => ({ value: key, label: LAYOUT_LABELS[key] ?? key }))}
            />
          </div>
        )}
      </div>

      <div className="field">
        <label>Проливы</label>
        <Segmented
          value={entry}
          onChange={setEntry}
          options={[
            { value: "verdict", label: "годно/негодно" },
            { value: "manual", label: "внести вручную" },
          ]}
        />
      </div>

      {entry === "verdict" && (
        <>
          <div className="field" style={{ maxWidth: 320 }}>
            <label htmlFor="fw-initial">
              Показания счётчика до поверки, м³{!manualUnsuitable && <span className="req">*</span>}
            </label>
            <input
              id="fw-initial"
              className="big-input"
              inputMode="decimal"
              value={initialReading}
              onChange={(e) => setInitialReading(e.target.value)}
              placeholder="например 229,083"
            />
          </div>
          <div className="field">
            <label>Режимы — годно/негодно</label>
            <p className="hint">
              Отметьте каждый режим. Расход, показания и объём по эталону подставит система — годно в допуске,
              негодно с выходом за допуск{layout === "extended9" ? " (на всех трёх проливах режима)" : ""}.
            </p>
          </div>
          <div className="runs">
            {uniqueModes.map((m) => (
              <fieldset className="run" key={m.mode}>
                <legend>
                  {m.label} <span className="sub">{m.seconds} с</span>
                </legend>
                <Segmented
                  value={verdicts[m.mode] ?? true ? "pass" : "fail"}
                  onChange={(v) => setVerdicts((current) => ({ ...current, [m.mode]: v === "pass" }))}
                  options={[
                    { value: "pass", label: "Годно" },
                    { value: "fail", label: "Негодно" },
                  ]}
                />
              </fieldset>
            ))}
          </div>
        </>
      )}

      {entry === "manual" && (
      <>
      <div className="field">
        <label>Объём по счётчику считаю</label>
        <Segmented
          value={method}
          onChange={setMethod}
          options={[
            { value: "readings", label: "по показаниям" },
            { value: "pulses", label: "по импульсам" },
            { value: "direct", label: "вручную" },
          ]}
        />
      </div>
      {method === "pulses" && (
        <div className="field" style={{ maxWidth: 260 }}>
          <label htmlFor="fw-pulse">Коэффициент K, л/имп.<span className="req">*</span></label>
          <input id="fw-pulse" className="big-input" inputMode="decimal" value={pulseWeight} onChange={(e) => setPulseWeight(e.target.value)} />
        </div>
      )}

      <div className="runs">
        {modes.map((mode, index) => {
          const row = rows[index] ?? emptyRow();
          return (
            <fieldset className="run" key={index}>
              <legend>
                Пролив {index + 1} · {mode.label} <span className="sub">{mode.seconds} с</span>
              </legend>
              <div className="run-grid">
                <NumberInput id={`r${index}-q`} label="Расход Q, м³/ч" value={row.flow_rate} onChange={(v) => updateRow(index, { flow_rate: v })} />
                <NumberInput id={`r${index}-ve`} label="Объём по эталону, м³" value={row.volume_standard} onChange={(v) => updateRow(index, { volume_standard: v })} />
                {method === "readings" && (
                  <>
                    <NumberInput id={`r${index}-rs`} label="Показания в начале" value={row.reading_start} onChange={(v) => updateRow(index, { reading_start: v })} />
                    <NumberInput id={`r${index}-re`} label="Показания в конце" value={row.reading_end} onChange={(v) => updateRow(index, { reading_end: v })} />
                  </>
                )}
                {method === "pulses" && (
                  <NumberInput id={`r${index}-p`} label="Импульсы" value={row.pulses} onChange={(v) => updateRow(index, { pulses: v.replace(/\D/g, "") })} />
                )}
                {method === "direct" && (
                  <NumberInput id={`r${index}-vm`} label="Объём по счётчику, м³" value={row.volume_meter} onChange={(v) => updateRow(index, { volume_meter: v })} />
                )}
              </div>
            </fieldset>
          );
        })}
      </div>
      </>
      )}

      <div className="field">
        <label>Проверки пройдены</label>
        <div className="check-row">
          {Object.entries(layoutsInfo.checks).map(([key, label]) => (
            <label key={key} className={`check-chip ${checks[key] ?? true ? "on" : "off"}`}>
              <input
                type="checkbox"
                checked={checks[key] ?? true}
                onChange={(event) => setChecks((current) => ({ ...current, [key]: event.target.checked }))}
              />
              {label.replace(/\s*\(.*\)$/, "")}
            </label>
          ))}
        </div>
        <p className="hint">Снимите галочку, если проверка не пройдена — счётчик будет признан непригодным.</p>
      </div>

      <details className="more">
        <summary>Дополнительно: температура воды</summary>
        <div className="field" style={{ maxWidth: 260, marginTop: 8 }}>
          <label htmlFor="fw-water-temp">Температура воды, °C</label>
          <input id="fw-water-temp" className="big-input" inputMode="decimal" value={waterTemp} onChange={(e) => setWaterTemp(e.target.value)} placeholder="если измеряли" />
        </div>
      </details>

      <div className={`unsuitable ${manualUnsuitable ? "on" : ""}`}>
        <label className="toggle">
          <input type="checkbox" checked={manualUnsuitable} onChange={(event) => setManualUnsuitable(event.target.checked)} />
          Счётчик непригоден по другой причине (разбит, заклинило, нет пломбы…)
        </label>
        {manualUnsuitable && (
          <>
            <div className="chip-row">
              {layoutsInfo.common_unsuitability_reasons.map((reason) => (
                <button
                  type="button"
                  key={reason}
                  className={`chip ${manualReason === reason ? "active" : ""}`}
                  onClick={() => setManualReason(reason)}
                >
                  {reason}
                </button>
              ))}
            </div>
            <div className="field">
              <label htmlFor="fw-reason-text">Причина<span className="req">*</span></label>
              <input
                id="fw-reason-text"
                className="big-input"
                value={manualReason}
                onChange={(event) => setManualReason(event.target.value)}
                placeholder="выберите выше или впишите свою"
              />
            </div>
            <p className="hint">
              {entry === "verdict"
                ? "Если снять измерения невозможно — оставьте показания до поверки пустыми."
                : "Если снять измерения невозможно — оставьте проливы пустыми."}
            </p>
          </>
        )}
      </div>

      <button className="primary big wide" type="submit" disabled={busy}>
        {busy ? "Сохраняю…" : "Сохранить и посчитать"}
      </button>
      {error && <div className="error">{error}</div>}
      {queuedNotice && (
        <div className="verdict queued">Связи нет — сохранено в телефоне. Отправится само, когда появится связь.</div>
      )}
      {result && (
        <div className={`verdict ${result.suitable ? "ok" : "bad"}`}>
          <b>{result.suitable ? "ГОДЕН" : "НЕ ГОДЕН"}</b>
          {!result.suitable && <span>{result.reasons.join("; ")}</span>}
          {result.needs_review && <span>есть строки на сверку у метролога</span>}
        </div>
      )}
    </form>
  );
}

/** Измерения по шаблону поверки (манометры, весы, гири… — всё, кроме счётчиков воды).
 * Шаблон составил ассистент по методике, метролог проверил; поверитель вносит только параметры
 * прибора (если их нет у типа), отметки по операциям и показания в поверяемых точках. Считает
 * и печатает протокол EI_doc (apps.verification.templates). Отправка — через ту же офлайн-очередь. */
function TemplateMeasurementForm({
  verification,
  info,
  onSaved,
}: {
  verification: CachedVerification;
  info: TemplateForVerification;
  onSaved: () => void;
}) {
  const template = info.template!;
  const plan = template.plan;
  const saved = info.saved ?? null;
  const fromType = new Set(info.params_from_type ?? []);
  const [params, setParams] = useState<Record<string, string>>(() =>
    Object.fromEntries(plan.params.map((p) => [p.key, (info.params?.[p.key] ?? "").replace(".", ",")])),
  );
  const [modes, setModes] = useState(info.modes ?? []);
  const [kind, setKind] = useState<"periodic" | "primary">((saved?.kind as "periodic" | "primary") ?? "periodic");
  const [operations, setOperations] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      plan.operations.map((op) => [op.key, saved?.operations?.find((x) => x.key === op.key)?.passed !== false]),
    ),
  );
  const [verdicts, setVerdicts] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(plan.modes.map((m) => [m.key, saved?.verdicts?.[m.key] ?? true])),
  );
  const [conditions, setConditions] = useState<Record<string, string>>(() => ({ ...(saved?.conditions ?? {}) }));
  const [manualUnsuitable, setManualUnsuitable] = useState(Boolean(saved?.manual_unsuitable));
  const [manualReason, setManualReason] = useState(saved?.manual_unsuitability_reason ?? "");
  // Набор эталонов из «Перечня применяемых эталонов»: свой (закреплённый за поверителем) — по умолчанию.
  const kits = info.kits ?? [];
  const [kitId, setKitId] = useState<number | null>(
    () => saved?.kit?.id ?? kits.find((k) => k.own)?.id ?? (kits.length === 1 ? kits[0].id : null),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<MeasurementsResult | null>(null);
  const [queuedNotice, setQueuedNotice] = useState(false);

  // Точки зависят от параметров прибора (25 % ВПИ и т. п.) — пересчитываем на сервере, когда всё внесено.
  const paramsKey = JSON.stringify(params);
  useEffect(() => {
    if (plan.params.some((p) => !params[p.key]?.trim())) return;
    const handle = setTimeout(() => {
      loadTemplateInfo(verification, params)
        .then((fresh) => {
          if (fresh.modes?.length) setModes(fresh.modes);
        })
        .catch(() => undefined);
    }, 400);
    return () => clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKey]);

  const labelOf = (key: string) => modes.find((m) => m.key === key)?.label || plan.modes.find((m) => m.key === key)?.label || key;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setResult(null);
    setQueuedNotice(false);
    const missingParam = plan.params.find((p) => !params[p.key]?.trim());
    if (missingParam) {
      setError(`Не заполнен параметр прибора: ${missingParam.label}`);
      return;
    }
    if (manualUnsuitable && !manualReason.trim()) {
      setError("Укажите причину непригодности");
      return;
    }
    if (kits.length > 1 && !kitId) {
      setError("Выберите набор эталонов — что брали на эту поверку");
      return;
    }
    const dot = (v: string) => v.trim().replace(",", ".");
    const payload: TemplateMeasurementsPayload = {
      template_id: template.id,
      kind,
      params: Object.fromEntries(Object.entries(params).filter(([k]) => !fromType.has(k)).map(([k, v]) => [k, dot(v)])),
      operations,
      // Годно/негодно по точкам — показания подберёт сервер (apps.verification.synth).
      // При ручной негодности (разбит и т. п.) показания не нужны вовсе.
      verdicts: manualUnsuitable ? {} : Object.fromEntries(plan.modes.map((m) => [m.key, verdicts[m.key] ?? true])),
      conditions: Object.fromEntries(Object.entries(conditions).filter(([, v]) => v.trim()).map(([k, v]) => [k, dot(v)])),
      manual_unsuitable: manualUnsuitable,
      manual_unsuitability_reason: manualUnsuitable ? manualReason.trim() : "",
      kit: kitId,
    };
    setBusy(true);
    try {
      const outcome = await saveMeasurements(verification.client_id, payload);
      if (outcome.queued) setQueuedNotice(true);
      else setResult(outcome.result);
      onSaved();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось сохранить измерения");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card" onSubmit={submit}>
      <h3>Поверка по шаблону</h3>
      <p className="hint">
        {template.title} · {plan.method}
        {template.needs_review && <> · <span className="pill warn">шаблон ждёт проверки метролога</span></>}
      </p>

      <div className="field">
        <label>Вид поверки</label>
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "periodic", label: "Периодическая" },
            { value: "primary", label: "Первичная" },
          ]}
        />
      </div>

      {kits.length > 1 && (
        <div className="field">
          <label>Эталоны — какой набор брали</label>
          <div className="chip-row">
            {kits.map((k) => (
              <button
                type="button"
                key={k.id}
                className={`chip ${kitId === k.id ? "active" : ""}`}
                title={[k.standards_text, k.aux_text].filter(Boolean).join("\n")}
                onClick={() => setKitId(k.id)}
              >
                {(k.scope || k.section).split("\n")[0].slice(0, 60)}
                {k.employee_name ? ` · ${k.employee_name}` : ""}
              </button>
            ))}
          </div>
        </div>
      )}
      {kits.length === 1 && (
        <p className="hint">Эталоны: {kits[0].standards_text.split("\n")[0] || kits[0].scope} — из перечня компании.</p>
      )}

      {plan.params.length > 0 && (
        <div className="form-grid">
          {plan.params.map((p) =>
            fromType.has(p.key) ? (
              <div className="field" key={p.key}>
                <label>{p.label}</label>
                <div className="sub">{params[p.key]} {p.unit} · из типа СИ</div>
              </div>
            ) : (
              <NumberInput
                key={p.key}
                id={`tp-${p.key}`}
                label={`${p.label}${p.unit ? `, ${p.unit}` : ""}`}
                value={params[p.key] ?? ""}
                onChange={(v) => setParams((current) => ({ ...current, [p.key]: v }))}
              />
            ),
          )}
        </div>
      )}

      <div className="field">
        <label>Операции поверки — соответствует</label>
        <div className="check-row">
          {plan.operations.map((op) => (
            <label key={op.key} className={`check-chip ${operations[op.key] ? "on" : "off"}`}>
              <input
                type="checkbox"
                checked={operations[op.key]}
                onChange={(event) => setOperations((current) => ({ ...current, [op.key]: event.target.checked }))}
              />
              {op.label}
            </label>
          ))}
        </div>
        <p className="hint">Снимите галочку, если операция не пройдена — прибор будет признан непригодным.</p>
      </div>

      <div className="field">
        <label>Поверяемые точки — годно/негодно</label>
        <p className="hint">
          Отметьте каждую точку: годна или негодна. Показания подставит система — годно в допуске,
          негодно с выходом за допуск.
        </p>
      </div>

      <div className="runs">
        {plan.modes.map((m) => {
          const grid = info.grid?.find((g) => g.key === m.key);
          const detail = grid
            ? [
                grid.points.join(", "),
                ...grid.characteristics.map((c) => `${c.label}: ${c.tolerance}`),
              ].filter(Boolean).join(" · ")
            : [
                plan.points.map((p) => p.label).join(", "),
                ...plan.characteristics.map((c) => `${c.label}: ${c.tolerance_text ?? ""}`),
              ].filter(Boolean).join(" · ");
          return (
            <fieldset className="run" key={m.key}>
              <legend>
                {labelOf(m.key)}
                {plan.unit && !labelOf(m.key).includes(plan.unit) && <span className="sub"> {plan.unit}</span>}
              </legend>
              <Segmented
                value={verdicts[m.key] ? "pass" : "fail"}
                onChange={(v) => setVerdicts((current) => ({ ...current, [m.key]: v === "pass" }))}
                options={[
                  { value: "pass", label: "Годно" },
                  { value: "fail", label: "Негодно" },
                ]}
              />
              <p className="hint">{detail}</p>
            </fieldset>
          );
        })}
      </div>

      {plan.extra_conditions.length > 0 && (
        <div className="form-grid">
          {plan.extra_conditions.map((c) => (
            <NumberInput
              key={c.key}
              id={`tc-${c.key}`}
              label={`${c.label}${c.unit ? `, ${c.unit}` : ""}`}
              value={conditions[c.key] ?? ""}
              onChange={(v) => setConditions((current) => ({ ...current, [c.key]: v }))}
            />
          ))}
        </div>
      )}

      <div className={`unsuitable ${manualUnsuitable ? "on" : ""}`}>
        <label className="toggle">
          <input type="checkbox" checked={manualUnsuitable} onChange={(event) => setManualUnsuitable(event.target.checked)} />
          Прибор непригоден по другой причине (разбит, нет пломбы, не работает…)
        </label>
        {manualUnsuitable && (
          <div className="field">
            <label htmlFor="tp-reason">Причина<span className="req">*</span></label>
            <input id="tp-reason" className="big-input" value={manualReason} onChange={(e) => setManualReason(e.target.value)} />
          </div>
        )}
      </div>

      <button className="primary big wide" type="submit" disabled={busy}>
        {busy ? "Сохраняю…" : "Сохранить и посчитать"}
      </button>
      {error && <div className="error">{error}</div>}
      {queuedNotice && (
        <div className="verdict queued">Связи нет — сохранено в телефоне. Отправится само, когда появится связь.</div>
      )}
      {result && (
        <div className={`verdict ${result.suitable ? "ok" : "bad"}`}>
          <b>{result.suitable ? "ГОДЕН" : "НЕ ГОДЕН"}</b>
          {!result.suitable && <span>{result.reasons.join("; ")}</span>}
        </div>
      )}
    </form>
  );
}

/** Протокол поверки — черновик, пока не подписан в журнале. */
function ProtocolDownloads({ verification, wordToo }: { verification: CachedVerification; wordToo: boolean }) {
  const [error, setError] = useState("");
  if (verification.server_id == null || verification.status === "draft") return null;
  const get = (fmt: "pdf" | "docx") =>
    downloadVerificationProtocol(verification.server_id!, fmt).catch((exc) =>
      setError(exc instanceof Error ? exc.message : "Не удалось скачать протокол"),
    );
  return (
    <div className="card">
      <div className="actions">
        <button type="button" onClick={() => void get("pdf")}><Icon name="download" size={16} /> Протокол PDF</button>
        {wordToo && <button type="button" onClick={() => void get("docx")}><Icon name="download" size={16} /> Протокол Word</button>}
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

/** Какая форма нужна этому прибору: счётчик воды — своя, остальное — по шаблону поверки. */
function VerificationEntry({
  verification,
  layoutsInfo,
  onSaved,
}: {
  verification: CachedVerification;
  layoutsInfo: LayoutsResponse | null;
  onSaved: () => void;
}) {
  const [info, setInfo] = useState<(TemplateForVerification & { offline?: boolean }) | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    loadTemplateInfo(verification)
      .then(setInfo)
      .catch((exc) => setError(exc instanceof Error ? exc.message : "Не удалось загрузить шаблон поверки"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verification.client_id, verification.server_id]);

  if (error) return <div className="error">{error}</div>;
  if (!info) return <div className="loading">Загружаю форму измерений…</div>;
  if (info.engine === "template") {
    if (!info.template) {
      return (
        <div className="card">
          <b>Для этого типа нет шаблона протокола поверки</b>
          <p className="hint">
            Протокол по {verification.si_type_name} делается по шаблону: ассистент соберёт его по методике поверки и
            документам типа из Госреестра, вы проверите и нажмёте «Продолжить» — после этого здесь появится форма.
          </p>
          <button type="button" className="primary sm" onClick={() => (window.location.hash = `#/si-templates/${verification.si_type_id}`)}>
            <Icon name="layers" size={14} /> Создать шаблон протокола
          </button>
        </div>
      );
    }
    return (
      <>
        <TemplateMeasurementForm key={verification.client_id} verification={verification} info={info} onSaved={onSaved} />
        <ProtocolDownloads verification={verification} wordToo />
      </>
    );
  }
  return layoutsInfo ? (
    <>
      <MeasurementForm key={verification.client_id} verification={verification} layoutsInfo={layoutsInfo} onSaved={onSaved} />
      <ProtocolDownloads verification={verification} wordToo={false} />
    </>
  ) : (
    <div className="loading">Загружаю форму измерений…</div>
  );
}

function SyncBar({
  online,
  queued,
  problems,
  onRemove,
}: {
  online: boolean;
  queued: number;
  problems: OutboxItem[];
  onRemove: (id: string) => void;
}) {
  return (
    <>
      <div className={`sync-bar ${online ? "ok" : "off"} ${queued > 0 ? "has-queue" : ""}`}>
        <Icon name={online ? (queued > 0 ? "upload" : "wifi") : "wifiOff"} size={17} />
        <span className="grow">
          {online ? "" : "Нет связи — всё сохраняется в телефоне. "}
          {queued > 0 && `Ждут отправки: ${queued}`}
        </span>
        {queued > 0 && (
          // Не завязано на online — статус связи браузера ненадёжен, а сама
          // попытка отправки сама разберётся, есть сеть или нет (см. flush()).
          <button type="button" className="sm" onClick={() => void flush()}>
            Отправить сейчас
          </button>
        )}
      </div>
      {problems.length > 0 && (
        <div className="card warn-card">
          <b>Не удалось отправить</b>
          <ul className="item-list">
            {problems.map((item) => (
              <li key={item.id}>
                <span className="name">
                  {item.kind === "create_verification" ? "Новый счётчик" : "Измерения"}
                  {" — "}
                  <span className="sub">{item.last_error || "не удалось отправить"}</span>
                </span>
                <button type="button" className="sm" onClick={() => onRemove(item.id)}>
                  Убрать
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

const OPEN_STATUSES = ["planned", "in_progress"];

type Period = "active" | "closed";

/** «Приёмки» — заказы: группы по тому, где заказ сейчас, а не по дате выезда. */
function groupLab(list: WorkOrder[], period: Period): { title: string; orders: WorkOrder[]; withDate: boolean }[] {
  const recent = [...list].sort((a, b) => (b.received_at ?? b.created_at).localeCompare(a.received_at ?? a.created_at));
  const labOnly = recent.filter((o) => o.kind === "lab");
  const field = recent.filter((o) => o.kind !== "lab");
  if (period === "closed") {
    return [
      { title: "Выданы", orders: labOnly.filter((o) => o.issued_at && o.status !== "cancelled"), withDate: true },
      { title: "Закрытые выезды без даты", orders: field.filter((o) => !OPEN_STATUSES.includes(o.status)), withDate: true },
      { title: "Отменены", orders: labOnly.filter((o) => o.status === "cancelled"), withDate: true },
    ].filter((g) => g.orders.length > 0);
  }
  const stage = (o: WorkOrder) => orderStage(o).label;
  return [
    { title: "Готовы к выдаче", orders: labOnly.filter((o) => stage(o) === "Готов к выдаче"), withDate: false },
    { title: "В работе", orders: labOnly.filter((o) => stage(o) === "Поверка" || stage(o) === "Приём"), withDate: false },
    { title: "Выезды без даты — назначьте день, и они уйдут во «Выезды»", orders: field, withDate: false },
  ].filter((g) => g.orders.length > 0);
}

const isOpenOrder = (o: WorkOrder) =>
  o.kind === "lab" ? !o.issued_at && o.status !== "cancelled" : OPEN_STATUSES.includes(o.status);

export default function FieldWork({
  me, isManager = false, openOrderId, backLabel, fallbackTitle, onClose,
}: {
  me: Me | null;
  isManager?: boolean;
  /** Экран открыт на одном наряде — так его встраивает командировка (адрес = наряд). */
  openOrderId?: number;
  backLabel?: string;
  /** Что показать заголовком, если наряд не удалось загрузить (нет связи). */
  fallbackTitle?: string;
  onClose?: () => void;
}) {
  const embedded = openOrderId != null;
  const [period, setPeriod] = useState<Period>("active");
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [selectedOrder, setSelectedOrder] = useState<number | null>(openOrderId ?? null);
  const [verifications, setVerifications] = useState<CachedVerification[]>([]);
  const [selectedVerification, setSelectedVerification] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [layoutsInfo, setLayoutsInfo] = useState<LayoutsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [online, setOnline] = useState(isOnline());
  const [queued, setQueued] = useState(0);
  const [outboxProblems, setOutboxProblems] = useState<OutboxItem[]>([]);
  const [creatingOrder, setCreatingOrder] = useState(false);
  // Оболочка: «Новая приёмка» из палитры, клавиша N, большая кнопка на телефоне.
  useModeAction("intake", {
    new: () => { setSelectedOrder(null); setCreatingOrder(true); },
    "open-order": (id) => typeof id === "number" && setSelectedOrder(id),
  }, !embedded);

  // Бланк с QR и распознавание — второй срез офлайна (claude/scans.md).
  // В отличие от остального экрана это НЕ офлайн-функция: печать и
  // распознавание требуют связи, ими пользуются уже вернувшись с
  // режимного объекта, где телефон вообще нельзя было доставать.
  const [scans, setScans] = useState<ScanUploadResult[]>([]);
  const [scanBusy, setScanBusy] = useState(false);
  const [scanError, setScanError] = useState("");
  const [reviewScanId, setReviewScanId] = useState<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const update = () => setOnline(isOnline());
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // Справочник типов — в телефон заранее, чтобы искать счётчик и без связи.
  useEffect(() => {
    void refreshSiTypeCache();
    void refreshTemplateCache();
  }, []);

  const refreshQueueCount = useCallback(() => {
    void pendingCount().then(setQueued);
    void outboxErrors().then(setOutboxProblems);
  }, []);

  const reloadVerifications = useCallback(async () => {
    if (selectedOrder == null) return;
    setVerifications(await listVerifications(selectedOrder));
  }, [selectedOrder]);

  const reloadScans = useCallback(async () => {
    if (selectedOrder == null) {
      setScans([]);
      return;
    }
    try {
      setScans(await fetchWorkOrderScans(selectedOrder));
    } catch (exc) {
      setScanError(exc instanceof Error ? exc.message : "Не удалось загрузить сканы");
    }
  }, [selectedOrder]);

  useEffect(() => {
    void reloadScans();
    setReviewScanId(null);
  }, [reloadScans]);

  const handlePrintBlank = () => {
    if (selectedOrder == null) return;
    setScanError("");
    downloadBlank(selectedOrder).catch((exc) => setScanError(exc instanceof Error ? exc.message : "Не удалось скачать бланк"));
  };

  const handleUploadScan = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || selectedOrder == null) return;
    setScanBusy(true);
    setScanError("");
    try {
      const uploaded = await uploadScan(selectedOrder, file);
      setScans((current) => [uploaded, ...current]);
      setReviewScanId(uploaded.id);
    } catch (exc) {
      setScanError(exc instanceof Error ? exc.message : "Не удалось загрузить фото");
    } finally {
      setScanBusy(false);
    }
  };

  const handleScanApplied = (verification: FieldVerification) => {
    setReviewScanId(null);
    void reloadScans();
    void reloadVerifications();
    setSelectedVerification(verification.client_id);
  };

  useEffect(() => {
    refreshQueueCount();
    return subscribe(() => {
      refreshQueueCount();
      void reloadVerifications();
    });
  }, [refreshQueueCount, reloadVerifications]);

  useEffect(() => {
    // Менеджер видит выезды всей фирмы, поверитель — только свои.
    const employeeId = me?.employee?.id;
    if (!isManager && !employeeId) return;
    setLoading(true);
    // Адреса командировок в общий список не попадают — они живут во вкладке «Командировки».
    const filters = embedded
      ? { id: String(openOrderId) }
      : { trip: "none", ...(isManager ? {} : { assigned_employee: String(employeeId) }) };
    fetchWorkOrders(filters)
      .then(setOrders)
      .catch((exc) => setError(exc instanceof Error ? exc.message : "Не удалось загрузить выезды"))
      .finally(() => setLoading(false));
  }, [me, isManager, embedded, openOrderId]);

  const cancelOrder = async (target: WorkOrder) => {
    const ok = await confirmDialog({
      title: "Отменить выезд?",
      text: `${target.site || `Выезд №${target.id}`} — выезд пропадёт у поверителя, заявка станет отменённой.`,
      ok: "Отменить выезд",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      const updated = await setWorkOrderStatus(target.id, "cancelled");
      setOrders((current) => current.map((o) => (o.id === target.id ? { ...o, ...updated } : o)));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось отменить выезд");
    }
  };

  const removeInstrument = async (target: CachedVerification) => {
    const ok = await confirmDialog({
      title: "Удалить прибор?",
      text: `${target.si_type_name || "Прибор"} № ${target.serial_number} — вместе с измерениями, фото и черновиком протокола. ` +
        "Подписанный протокол так не удалить — его аннулируют в журнале.",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      await removeVerification(target);
      setSelectedVerification(null);
      setFixing(false);
      setVerifications((current) => current.filter((v) => v.client_id !== target.client_id));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось удалить прибор");
    }
  };

  const deleteOrder = async (target: WorkOrder) => {
    const ok = await confirmDialog({
      title: target.kind === "lab" ? "Удалить приёмку?" : "Удалить выезд?",
      text: `${orderTitle(target)} — со всеми приборами (${verifications.length}), измерениями и черновиками протоколов. ` +
        "Если по ней уже подписаны протоколы, удалить не получится.",
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      await deleteWorkOrder(target.id);
      setOrders((current) => current.filter((o) => o.id !== target.id));
      if (embedded) onClose?.();
      else setSelectedOrder(null);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "Не удалось удалить");
    }
  };

  useEffect(() => {
    loadLayouts()
      .then(setLayoutsInfo)
      .catch((exc) => setError(exc instanceof Error ? exc.message : "Не удалось загрузить раскладки измерений"));
  }, []);

  useEffect(() => {
    void reloadVerifications();
  }, [reloadVerifications]);

  // Прокрутка наверх при смене шага — на телефоне иначе остаёшься внизу.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [selectedOrder, selectedVerification]);

  if (!me) return <Spinner />;
  if (!isManager && !me.employee) {
    return (
      <EmptyState icon="lock" title="Нет привязки к сотруднику">
        Экран доступен сотрудникам с привязанной учётной записью — попросите руководителя связать её с вашей карточкой.
      </EmptyState>
    );
  }

  const order = orders.find((o) => o.id === selectedOrder) ?? null;
  const activeVerification = verifications.find((v) => v.client_id === selectedVerification) ?? null;

  const syncBar = (
    <>
    <PageActions>
      <span className={`status-dot ${online ? "" : "off"}`}>{online ? "На связи" : "Нет связи"}</span>
    </PageActions>
    <SyncBar
      online={online}
      queued={queued}
      problems={outboxProblems}
      onRemove={(id) => void removeOutboxItem(id).then(refreshQueueCount)}
    />
    </>
  );

  // --- Шаг 1: выезды ---------------------------------------------------
  if (selectedOrder == null) {
    const shown = orders.filter((o) => isOpenOrder(o) === (period === "active"));
    const sections = groupLab(shown, period);
    // Руководство видит все приёмки фирмы таблицей: ответственный — прямо в строке.
    const control = isControlRole(me.role);
    return (
      <div className={control ? "" : "narrow"}>
        {syncBar}
        <PageActions>
          <button type="button" className="primary" onClick={() => setCreatingOrder(true)}>
            <Icon name="plus" size={16} /> Приём
          </button>
        </PageActions>
        {creatingOrder && (
          <OrderModal
            onClose={() => setCreatingOrder(false)}
            onSaved={(created) => {
              setCreatingOrder(false);
              setOrders((current) => [created, ...current]);
              setSelectedOrder(created.id);
              setAdding(true);
            }}
          />
        )}
        <div className="toolbar">
          <Segmented
            value={period}
            options={[
              { value: "active", label: "Активные" },
              { value: "closed", label: "Выданные" },
            ]}
            onChange={setPeriod}
          />
        </div>
        {error && <div className="error">{error}</div>}
        {loading && <Spinner />}
        {control && !loading && (
          <LabBoard
            orders={shown}
            onOpen={setSelectedOrder}
            onChanged={(fresh) => {
              if (fresh) setOrders((current) => current.map((o) => (o.id === fresh.id ? { ...o, ...fresh } : o)));
              else void fetchWorkOrders({ trip: "none" }).then(setOrders).catch(() => undefined);
            }}
          />
        )}
        {!control && !loading && shown.length === 0 && (
          <EmptyState
            icon={period === "closed" ? "checkCircle" : "inbox"}
            title={period === "closed" ? "Выданных заказов пока нет" : "Заказов в работе нет"}
            action={period === "active" ? (
              <button type="button" className="primary" onClick={() => setCreatingOrder(true)}>
                <Icon name="plus" size={16} /> Принять приборы
              </button>
            ) : undefined}
          >
            {period === "active" && "Привезли приборы — заведите заказ по ИНН заказчика, внесите приборы и распечатайте акт приёма. Выезды по адресам — во вкладке «Выезды»."}
          </EmptyState>
        )}
        {!control && sections.map((section) => (
          <div key={section.title}>
            <div className={`list-section ${section.title === "Просрочены" ? "crit" : ""}`}>
              {section.title} <span className="count">{section.orders.length}</span>
            </div>
            <div className="card-list">
              {section.orders.map((o) => (
                <button type="button" className="card tap" key={o.id} onClick={() => setSelectedOrder(o.id)}>
                  <div className="order-row">
                    {o.kind !== "lab" && <div className="order-time">
                      {o.scheduled_time ? o.scheduled_time.slice(0, 5) : section.withDate && o.scheduled_date ? "" : "—"}
                      {section.withDate && o.scheduled_date && (
                        <small>{new Date(o.scheduled_date).toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "")}</small>
                      )}
                    </div>}
                    <div className="grow">
                      <b>{orderTitle(o)}</b>
                      <OrderLine o={o} isManager={isManager} />
                    </div>
                    {o.kind === "lab" && <span className={`pill ${orderStage(o).tone}`}>{orderStage(o).label}</span>}
                    {o.verifications_total > 0 && (
                      <div className="order-progress">
                        {o.verifications_accepted} из {o.verifications_total}
                        <div className="mini-bar"><i style={{ width: `${(o.verifications_accepted / o.verifications_total) * 100}%` }} /></div>
                      </div>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }

  // --- Шаг 3: измерения одного счётчика --------------------------------
  if (activeVerification) {
    return (
      <div className="narrow">
        {syncBar}
        <button type="button" className="back" onClick={() => { setSelectedVerification(null); setFixing(false); }}>
          <Icon name="chevronLeft" size={20} /> {order ? orderTitle(order) : fallbackTitle || "Все приборы"}
        </button>
        <div className="card">
          <div className="card-head">
            <div className="grow">
              <b>{activeVerification.si_type_name || "Счётчик"}</b>
              <div className="sub">Заводской № {activeVerification.serial_number}</div>
            </div>
            <StatusBadge v={activeVerification} />
          </div>
          {online && activeVerification.si_type_id ? <SiTypeDocuments siTypeId={activeVerification.si_type_id} /> : null}
          {!fixing && (
            <div className="row" style={{ justifyContent: "flex-end", gap: 6, marginTop: 8 }}>
              <button type="button" className="sm ghost" onClick={() => setFixing(true)}
                      disabled={activeVerification.server_id == null}
                      title={activeVerification.server_id == null ? "Прибор ещё не отправлен — дождитесь связи" : "Ошиблись типом, номером или годом"}>
                <Icon name="pen" size={14} /> Исправить
              </button>
              <button type="button" className="sm ghost danger" onClick={() => void removeInstrument(activeVerification)}>
                <Icon name="trash" size={14} /> Удалить
              </button>
            </div>
          )}
          {error && <div className="error">{error}</div>}
        </div>
        {fixing && (
          <EditInstrumentForm
            verification={activeVerification}
            onCancel={() => setFixing(false)}
            onSaved={(fresh) => {
              setFixing(false);
              setVerifications((current) => current.map((v) => (v.client_id === fresh.client_id ? fresh : v)));
            }}
          />
        )}
        <VerificationEntry
          key={`${activeVerification.client_id}-${activeVerification.si_type_id}`}
          verification={activeVerification}
          layoutsInfo={layoutsInfo}
          onSaved={() => void reloadVerifications()}
        />
        <PhotosPanel verification={activeVerification} />
        <button type="button" className="big wide" onClick={() => { setSelectedVerification(null); setAdding(true); }}>
          <Icon name="plus" /> Следующий счётчик
        </button>
      </div>
    );
  }

  // --- Шаг 2: счётчики наряда -------------------------------------------
  return (
    <div className="narrow">
      {syncBar}
      <button
        type="button"
        className="back"
        onClick={() => {
          setAdding(false);
          if (embedded) onClose?.();
          else setSelectedOrder(null);
        }}
      >
        <Icon name="chevronLeft" size={20} /> {embedded ? backLabel || "Назад" : "Приёмки"}
      </button>
      {order?.kind === "lab" ? (
        <OrderHeader
          order={order}
          onError={setError}
          onChanged={(fresh) => setOrders((current) => current.map((o) => (o.id === fresh.id ? fresh : o)))}
        />
      ) : (<>
      <div className="detail-title">
        {order && (
          <div className="sub">
            {[formatDate(order.scheduled_date), order.scheduled_time?.slice(0, 5)].filter(Boolean).join(", ")}
          </div>
        )}
        <h2>{order?.site || fallbackTitle || "Адрес не указан"}</h2>
      </div>
      {order && (
        <div className="kv">
          <div><span className="k">Клиент</span><span className="v">{order.client || "—"}</span></div>
          <div><span className="k">Поверитель</span><span className="v">{order.assigned_employee || "—"}</span></div>
          {order.request_id != null && (
            <div><span className="k">Основание</span><span className="v">Заявка №{order.request_id}</span></div>
          )}
          {order.note && <div><span className="k">Примечание</span><span className="v">{order.note}</span></div>}
          <div>
            <span className="k">Состояние</span>
            <span className="v">{order.status_display}</span>
          </div>
        </div>
      )}
      {order && isManager && !embedded && OPEN_STATUSES.includes(order.status) && (
        <div className="row" style={{ justifyContent: "flex-end", margin: "-8px 0 8px" }}>
          <button type="button" className="sm ghost danger" onClick={() => void cancelOrder(order)}>
            <Icon name="ban" size={14} /> Отменить выезд
          </button>
        </div>
      )}
      </>)}
      {order && (order.kind === "lab" || !order.trip_id) && !order.issued_at && (
        <div className="row" style={{ justifyContent: "flex-end", margin: "-4px 0 8px" }}>
          <button type="button" className="sm ghost danger" onClick={() => void deleteOrder(order)}>
            <Icon name="trash" size={14} /> {order.kind === "lab" ? "Удалить приёмку" : "Удалить выезд"}
          </button>
        </div>
      )}
      {error && <div className="error">{error}</div>}

      <h2>Приборы <span className="count">{verifications.length}</span></h2>
      {verifications.length === 0 && !adding && <div className="empty small" style={{ textAlign: "left", padding: "0 4px 12px" }}>Пока ни одного — добавьте первый</div>}
      {verifications.length > 0 && (
        <p className="hint" style={{ margin: "-8px 4px 14px" }}>
          {embedded
            ? "Закончили с адресом — вернитесь в командировку и поставьте отметку «Выполнен»."
            : "Выезд закроется сам, когда все протоколы примут в журнале."}
        </p>
      )}
      {verifications.length > 0 && (
        <ListTable label="Приборы">
          <thead>
            <tr>
              <th>Прибор</th>
              <th className="nowrap">Зав. №</th>
              <th>Статус</th>
              <th aria-hidden="true" />
            </tr>
          </thead>
          <tbody>
            {verifications.map((v) => (
              <tr key={v.client_id} {...rowLink(() => setSelectedVerification(v.client_id))}>
                <td className="lt-main"><b>{v.si_type_name || "Счётчик"}</b></td>
                <td className="cell-mono nowrap">{v.serial_number}</td>
                <td><StatusBadge v={v} /></td>
                <ChevronCell />
              </tr>
            ))}
          </tbody>
        </ListTable>
      )}

      {adding ? (
        <AddInstrumentForm
          workOrderId={selectedOrder}
          onAdded={(v) => {
            setVerifications((current) => [v, ...current]);
            setAdding(false);
            setSelectedVerification(v.client_id);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="primary big wide" onClick={() => setAdding(true)}>
          <Icon name="plus" /> Добавить прибор
        </button>
      )}

      <details className="more card" open={scans.some((s) => s.verification == null) || reviewScanId != null}>
        <summary>Режимный объект, телефон нельзя — бумажный бланк</summary>
        <p className="hint">
          Распечатайте бланк, заполните от руки на месте, а вернувшись на связь, сфотографируйте его —
          система распознает цифры, вы только сверите.
        </p>
        <div className="actions">
          <button type="button" onClick={handlePrintBlank}><Icon name="printer" size={16} /> Распечатать бланк</button>
          <button type="button" onClick={() => fileInput.current?.click()} disabled={scanBusy}>
            <Icon name="camera" size={16} />
            {scanBusy ? "Загружаю…" : "Сфотографировать заполненный бланк"}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: "none" }}
            onChange={(event) => void handleUploadScan(event)}
          />
        </div>
        {scanError && <div className="error">{scanError}</div>}

        {scans.length > 0 && (
          <ul className="item-list">
            {scans.map((s) => (
              <li key={s.id}>
                <span className="name">
                  Бланк от {new Date(s.created_at).toLocaleString("ru-RU")}
                  {s.verification != null && <span className="pill ok"> внесён</span>}
                  {s.verification == null && s.error && <span className="pill warn"> {s.error}</span>}
                </span>
                {s.verification == null && (
                  <button type="button" className="sm" onClick={() => setReviewScanId(s.id === reviewScanId ? null : s.id)}>
                    {s.id === reviewScanId ? "Свернуть" : "Сверить"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}

        {reviewScanId != null && layoutsInfo && (
          <ScanReview
            scan={scans.find((s) => s.id === reviewScanId)!}
            layoutsInfo={layoutsInfo}
            onApplied={handleScanApplied}
            onDismiss={() => setReviewScanId(null)}
          />
        )}
      </details>
    </div>
  );
}
