import { ChevronDown, ChevronsUp } from "lucide-react";
import { rankDetails } from "../domain/rank-record";
import { dateLabel } from "../domain/dates";
import type { Person } from "../domain/types";

export function RankSummary({ person }: { person: Person }) {
  const records = person.events?.filter((e) => e.type === "rank")
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  if (!records?.length) return null;
  const rows = records.map((e) => <div key={e.id} className="rank-entry">
    <ChevronsUp size={19} aria-hidden="true" />
    <div><strong>{e.title}</strong>
      <small>{[rankDetails(e, person.sex), e.date ? dateLabel(e.date) : e.dateText].filter(Boolean).join(" · ")}</small>
    </div>
  </div>);
  return <section className="rank-summary" aria-label="Воинские звания">
    {rows.length === 1 ? rows[0] : <details>
      <summary>{rows[0]}<span>+{rows.length - 1}</span><ChevronDown size={14} /></summary>
      {rows.slice(1)}
    </details>}
  </section>;
}
