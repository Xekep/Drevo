import { useMemo } from "react";
import { X } from "lucide-react";
import { fullName, type Person } from "../domain";
import { PersonSearch } from "./person-search";
import { familyBranchesDescription } from "./member-access-copy";

export function MemberBranches({ people, personId, roots, busy, onChange }: {
  people: Person[];
  personId: string;
  roots: string[];
  busy: boolean;
  onChange: (ids: string[]) => void;
}) {
  const candidates = useMemo(() => {
    const excluded = new Set([personId, ...roots]);
    return people.filter(person => !excluded.has(person.id));
  }, [people, personId, roots]);
  return (
    <div className="admin-branch-editor">
      <p>{familyBranchesDescription}</p>
      <p>Выберите человека, чтобы добавить его кровных родственников вместе с их партнёрами и вторыми родителями их детей.</p>
      {roots.length > 0 && (
        <ul aria-label="Выбранные ветви">
          {roots.map(id => {
            const person = people.find(candidate => candidate.id === id);
            const name = person ? fullName(person) : "Карточка недоступна";
            return (
              <li key={id}>
                <span>{name}</span>
                <button type="button" disabled={busy} aria-label={`Убрать ветвь: ${name}`}
                  onClick={() => onChange(roots.filter(root => root !== id))}>
                  <X size={16} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <PersonSearch label="Добавить ветвь человека" value="" people={candidates}
        disabled={busy || roots.length >= 100}
        onChange={id => { if (id) onChange([...roots, id]); }} />
      {roots.length >= 100 && <small>Выбрано максимальное число дополнительных ветвей — 100.</small>}
    </div>
  );
}
