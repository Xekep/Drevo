import { useState } from "react";
import { useDocumentCatalog } from "./use-document-catalog";
import { pinnedArchivePath } from "../data/archive-context.ts";
import { archiveDocumentPath } from "../domain/archive-routes.ts";

export type DocumentOption = { id: string; title: string };

/** Chooses an existing document linked to this person; no file is copied. */
export function DocumentSourcePicker({
  personId,
  documentId,
  pageNumber,
  onChange,
  onPageChange,
}: {
  personId?: string;
  documentId?: string;
  pageNumber?: number;
  onChange: (document: DocumentOption | undefined) => void;
  onPageChange: (page: number | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { items, total, loading, error, loadMore } = useDocumentCatalog({
    query, personId, enabled: open && !!personId, pageSize: 20,
  });
  return (
    <div className="document-source-picker">
      {documentId && (
        <span>
          <a
            href={pinnedArchivePath(archiveDocumentPath(null, documentId, pageNumber))}
            target="_blank"
            rel="noopener noreferrer"
          >
            Открыть связанный документ
          </a>{" "}
          <button type="button" onClick={() => onChange(undefined)}>
            Убрать связь с документом
          </button>
        </span>
      )}
      {documentId && (
        <label className="document-source-page">
          Страница документа
          <input
            type="number"
            min={1}
            max={2000}
            value={pageNumber ?? ""}
            placeholder="Не указана"
            onChange={(event) => {
              const page = Number(event.target.value);
              onPageChange(
                event.target.value && Number.isInteger(page) && page >= 1 && page <= 2000
                  ? page
                  : undefined,
              );
            }}
          />
        </label>
      )}
      <button
        type="button"
        disabled={!personId}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {open
          ? "Закрыть выбор документа"
          : documentId
            ? "Другой документ"
            : "Связать с документом"}
      </button>
      {!personId && <small>Сначала сохраните карточку человека.</small>}
      {open && personId && (
        <div className="document-source-picker-list">
          <label>
            Найти документ человека
            <input
              value={query}
              maxLength={100}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={documentId === item.id}
              onClick={() => {
                onChange({ id: item.id, title: item.title });
                setOpen(false);
              }}
            >
              {item.title}
            </button>
          ))}
          {loading && <small role="status">Загружаем документы…</small>}
          {error && (
            <small role="alert">
              {error} <button type="button" onClick={loadMore}>Повторить</button>
            </small>
          )}
          {!loading && !error && !items.length && (
            <small>
              Документ не найден. Сначала привяжите его к человеку в разделе
              «Документы».
            </small>
          )}
          {!error && items.length < total && (
            <button
              type="button"
              disabled={loading}
              onClick={loadMore}
            >
              Показать ещё
            </button>
          )}
        </div>
      )}
    </div>
  );
}
