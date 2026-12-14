import { plural } from "../domain/dates";
import type { FamilyInsights } from "../domain/family-insights";

type Fact = FamilyInsights["facts"][number];
type OpenPerson = (id: string) => void;

function LifeOverlap({ data, onPerson }: {
  data: NonNullable<FamilyInsights["overlap"]>;
  onPerson: OpenPerson;
}) {
  const { rows, year, count, caption } = data;
  const start = Math.min(...rows.map(row => row.birth));
  const end = Math.max(...rows.map(row => row.end));
  const position = (value: number) => start === end ? 50 : 100 * (value - start) / (end - start);
  const marker = position(year);
  return (
    <section className="life-overlap insight-fact">
      <h2>Кто жил в одно время</h2>
      <div className="overlap-axis" aria-hidden="true">
        <div>
          {marker > 28 && <span>{start}</span>}
          <strong style={{ left: `${marker}%` }}>{year}</strong>
          {marker < 72 && <span className="axis-end">{end}</span>}
        </div>
      </div>
      {rows.map(row => {
        const title = `${row.name || row.label}, ${row.birth}–${row.openEnded ? "н. в." : row.end}`;
        const duplicate = rows.some(other => other.id !== row.id && other.label === row.label);
        return (
          <button key={row.id} type="button" title={title} aria-label={title}
            className="overlap-row" onClick={() => onPerson(row.id)}>
            <span><span>{row.label}</span>{duplicate && <small>{row.birth}</small>}</span>
            <span aria-hidden="true" className="overlap-track">
              <span className="overlap-life" style={{
                left: `${position(row.birth)}%`,
                width: `${position(row.end) - position(row.birth)}%`,
              }} />
              <span className="overlap-marker" style={{ left: `${marker}%` }} />
            </span>
          </button>
        );
      })}
      <p>Больше всего родных жили в {year} году — {count}&nbsp;{plural(count, "человек", "человека", "человек")}.
        {count > rows.length && ` На графике — ${rows.length} из ${count}.`}
        {caption && ` ${caption}`}
      </p>
    </section>
  );
}

function FactList({ facts, onPerson }: { facts: Fact[]; onPerson: OpenPerson }) {
  const groups: { personId?: string; facts: Fact[] }[] = [];
  for (const fact of facts) {
    const personId = fact.personIds?.length === 1 ? fact.personIds[0] : undefined;
    const group = personId && groups.find(item => item.personId === personId);
    if (group) group.facts.push(fact);
    else groups.push({ personId, facts: [fact] });
  }
  return (
    <div className="insight-list">
      {groups.map(({ personId, facts: entries }) => (
        <div key={entries[0].title} className="insight-group">
          {personId && <button className="insight-person" type="button"
            onClick={() => onPerson(personId)}>{entries[0].detail}</button>}
          {entries.map(fact => (
            <div key={fact.title} className="insight-fact insight-record">
              <strong>{fact.value}</strong>
              <div>{fact.title}{!personId && <small>{fact.detail}</small>}</div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function InsightFacts({ insights, onPerson }: {
  insights: FamilyInsights; onPerson: OpenPerson;
}) {
  const { facts, overlap } = insights;
  const visible = facts.slice(0, 4).filter((_, index) => index !== overlap?.factIndex);
  return <>
    <div className="insight-facts">
      {overlap && <LifeOverlap data={overlap} onPerson={onPerson} />}
      <FactList facts={visible} onPerson={onPerson} />
    </div>
    {facts.length > 4 && (
      <details className="insights-more">
        <summary>Ещё {facts.length - 4} {plural(facts.length - 4, "факт", "факта", "фактов")}</summary>
        <div className="secondary-facts">
          <FactList facts={facts.slice(4)} onPerson={onPerson} />
        </div>
      </details>
    )}
  </>;
}
