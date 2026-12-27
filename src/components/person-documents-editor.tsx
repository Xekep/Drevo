import { useEffect, useState } from "react";
import { BookOpenText, Link2, Unlink } from "lucide-react";
import { archiveFetch } from "../data/archive-fetch";
import { loadDocumentPages } from "../data/document-catalog";
import { useDocumentCatalog } from "./use-document-catalog";
import { pinnedArchivePath } from "../data/archive-context";
import { archiveDocumentPath } from "../domain/archive-routes";
import type { ListedDocument } from "./documents-catalog";
import "../styles/documents.css";

export function PersonDocumentsEditor({
  personId,
  disabled,
}: {
  personId?: string;
  disabled: boolean;
}) {
  const [linked, setLinked] = useState<ListedDocument[]>([]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { items, total, loading, error: catalogError, loadMore } =
    useDocumentCatalog({ query, revision, enabled: open });
  useEffect(() => {
    if (!personId) return;
    const request = new AbortController();
    void (async () => {
      try {
        const { items: all } = await loadDocumentPages<ListedDocument>(
          "/api/documents?personId=" + encodeURIComponent(personId),
          request.signal, Infinity,
        );
        if (!request.signal.aborted) setLinked(all);
      } catch (reason) {
        if (!request.signal.aborted)
          setError(
            reason instanceof Error
              ? reason.message
              : "Не удалось загрузить документы",
          );
      }
    })();
    return () => request.abort();
  }, [personId, revision]);

  async function change(entry: ListedDocument, attach: boolean) {
    if (!personId || busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      const ids = entry.people.map((person) => person.id);
      const response = await archiveFetch(`/api/documents/${entry.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          people: {
            expected: ids,
            next: attach
              ? [...new Set([...ids, personId])]
              : ids.filter((id) => id !== personId),
          },
        }),
      });
      const data = (await response.json()) as ListedDocument & {
        error?: string;
        accessChanged?: boolean;
      };
      if (!response.ok)
        throw new Error(data.error || "Не удалось изменить привязку");
      if (data.accessChanged) {
        setError("Привязка сохранена, но доступ изменился. Не повторяйте запрос; войдите снова.");
        return;
      }
      setLinked((current) =>
        attach
          ? [...current.filter((item) => item.id !== entry.id), data]
          : current.filter((item) => item.id !== entry.id),
      );
      setRevision((value) => value + 1);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Не удалось изменить привязку",
      );
      setRevision((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="person-documents-editor"
      aria-label="Документы человека"
    >
      <h3>
        <BookOpenText size={17} aria-hidden="true" /> Документы
      </h3>
      {!personId ? (
        <p className="field-hint">
          Сохраните нового человека, чтобы привязать к нему документ из каталога.
        </p>
      ) : (
        <>
          <p className="field-hint">
            Файлы из раздела «Документы». Кнопки «Привязать» и «Отвязать»
            сохраняют привязку сразу.
          </p>
          {!linked.length && (
            <p className="field-hint">Нет привязанных документов.</p>
          )}
          {linked.map((entry) => (
            <div className="person-document-row" key={entry.id}>
              <a
                href={pinnedArchivePath(archiveDocumentPath(null, entry.id))}
                target="_blank"
                rel="noreferrer"
              >
                {entry.title}
              </a>
              {entry.canDelete && (
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => void change(entry, false)}
                  aria-label={`Отвязать ${entry.title}`}
                >
                  <Unlink size={14} /> Отвязать
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            disabled={disabled || busy}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Link2 size={15} />{" "}
            {open ? "Закрыть выбор документов" : "Привязать документ из каталога"}
          </button>
          {open && (
            <div className="person-document-picker">
              <label>
                Найти документ
                <input
                  value={query}
                  maxLength={100}
                  placeholder="Название или сведения о документе"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
              <p className="field-hint">
                Привязывать можно свои документы. Администратору доступны все.
              </p>
              {items
                .filter(
                  (entry) =>
                    entry.canDelete &&
                    !linked.some((item) => item.id === entry.id),
                )
                .map((entry) => (
                  <div className="person-document-row" key={entry.id}>
                    <span>{entry.title}</span>
                    <button
                      type="button"
                      disabled={disabled || busy}
                      onClick={() => void change(entry, true)}
                    >
                      Привязать
                    </button>
                  </div>
                ))}
              {loading && <p role="status">Загружаем…</p>}
              {!loading && !catalogError &&
                !items.some(
                  (entry) =>
                    entry.canDelete &&
                    !linked.some((item) => item.id === entry.id),
                ) && (
                  <p className="field-hint">
                    На этой странице нет документов для привязки.
                  </p>
                )}
              {!catalogError && items.length < total && (
                <button
                  type="button"
                  disabled={loading || busy}
                  onClick={loadMore}
                >
                  Показать ещё
                </button>
              )}
            </div>
          )}
        </>
      )}
      {(error || (open && catalogError)) && (
        <p className="documents-upload-error" role="alert">
          {error || catalogError}{" "}
          <button
            type="button"
            onClick={() => {
              setError("");
              setRevision((value) => value + 1);
            }}
          >
            Повторить загрузку
          </button>
        </p>
      )}
    </section>
  );
}
