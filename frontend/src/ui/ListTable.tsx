/** Компактный список-таблица вместо стопки карточек.
 *
 * Одна строка — одна запись, колонки выровнены, по строке можно кликнуть (Enter/пробел с клавиатуры).
 * На телефоне второстепенные колонки (`hide-sm`) прячутся, а то, что в них было, показывает
 * подстрока `only-sm` в главной ячейке — таблица не уезжает вбок. Стили — styles.css, «Списки-таблицы». */

import type { KeyboardEvent, ReactNode } from "react";

export function ListTable({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div className="list-table-wrap">
      <table className={`list-table ${className ?? ""}`} aria-label={label}>{children}</table>
    </div>
  );
}

/** Пропсы для `<tr>`, который открывает запись. */
export function rowLink(onOpen: () => void, extraClass = "") {
  return {
    className: `clickable ${extraClass}`.trim(),
    tabIndex: 0,
    onClick: onOpen,
    onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => {
      if (e.target !== e.currentTarget) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); }
    },
  };
}

/** Последняя узкая ячейка со стрелкой «открыть». */
export function ChevronCell() {
  return <td className="lt-chev" aria-hidden="true" />;
}
