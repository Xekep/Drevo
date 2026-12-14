import { useMemo, type MouseEvent } from "react";
import { BookOpenCheck, CalendarRange, Camera, ChartNoAxesCombined } from "lucide-react";
import { InsightFacts } from "./insight-facts";
import { analyzeFamilyInsights, type Family } from "../domain";
import { ArchiveSummary } from "./archive-summary";
import type { FamilyInsights } from "../domain/family-insights";

export default function InsightsPage({
  family,
  loadingDetails,
  onPerson,
  onQuality,
  computedInsights,
}: {
  family: Family;
  loadingDetails: boolean;
  onPerson: (id: string) => void;
  onQuality: () => void;
  computedInsights?: FamilyInsights;
}) {
  const insights = useMemo(() => computedInsights || analyzeFamilyInsights(family), [family, computedInsights]);
  const openQuality = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onQuality();
  };
  if (!family.people.length)
    return (
      <section className="insights-page insights-empty">
        <ChartNoAxesCombined size={28} />
        <h1>Сводка архива</h1>
        <p>Сначала добавьте людей в древо. Пока здесь нечего подсчитать.</p>
      </section>
    );

  return (
    <section className="insights-page">
      <header className="insights-heading archive-overview">
        <div>
          <h1>Сводка архива</h1>
          <a
            className="insights-quality-link"
            href="/quality"
            onClick={openQuality}
          >
            Проверить данные
          </a>
        </div>
        <section
          className="insights-summary"
          aria-label="Семейный архив в цифрах"
        >
          <ArchiveSummary people={family.people} detailed />
        </section>
      </header>

      {loadingDetails && (
        <div className="insights-loading" role="status">
          Догружаем биографии, события, источники и фото. Часть показателей ещё
          обновится.
        </div>
      )}

      <InsightFacts insights={insights} onPerson={onPerson} />

      <div className="insights-columns">
        <article className="insights-card">
          <header>
            <div>
              <h2>Фамилии и имена</h2>
            </div>
          </header>
          <div className="name-ranking">
            <div>
              <h3>Фамилии</h3>
              {insights.topSurnames.map((item, index) => (
                <span key={item.label}>
                  <i>{index + 1}</i>
                  {item.label}
                  <b>{item.count}</b>
                </span>
              ))}
            </div>
            <div>
              <h3>Имена</h3>
              {insights.topNames.map((item, index) => (
                <span key={item.label}>
                  <i>{index + 1}</i>
                  {item.label}
                  <b>{item.count}</b>
                </span>
              ))}
            </div>
          </div>
        </article>

        <article className="insights-card data-card">
          <header>
            <div>
              <h2>Материалы</h2>
            </div>
          </header>
          <div className="archive-materials">
            <span>
              <Camera size={18} />
              <b>{insights.totals.photos}</b>
              <small>фотографий</small>
            </span>
            <span>
              <CalendarRange size={18} />
              <b>{insights.totals.events}</b>
              <small>событий жизни</small>
            </span>
            <span>
              <BookOpenCheck size={18} />
              <b>{insights.totals.sources}</b>
              <small>источников</small>
            </span>
          </div>
        </article>
      </div>
    </section>
  );
}
