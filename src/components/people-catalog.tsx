import { useMemo, useState } from "react";
import { ChevronRight, MapPin } from "lucide-react";
import { fullName, plural, type Person } from "../domain";
import {
  directoryPeople,
  directoryYears,
  type PeopleSort,
} from "../domain/people-directory";
import { Avatar } from "./person-panel";
import { LoadMore, useListLimit } from "./load-more";
import { ArchiveLink } from "./archive-link";
import { archiveTargetPath } from "../domain/archive-links";
import { scopedArchivePath } from "../data/archive-context";
import { PeopleFilterBuilder } from "./people-filter-builder";
import { BookmarkButton } from "./personal-bookmarks";
export function PeopleCatalog({
  people,
  query,
  onSelect,
  revision,
  personal,
}: {
  people: Person[];
  query: string;
  onSelect: (id: string) => void;
  revision: number;
  personal: boolean;
}) {
  const [sort, setSort] = useState<PeopleSort>("name");
  const [filteredIds, setFilteredIds] = useState<string[] | null>(null);
  const { limit, more } = useListLimit(`${sort}:${query}:${filteredIds?.join(",") || ""}`);
  const list = useMemo(
    () => { const ids = filteredIds ? new Set(filteredIds) : null; return directoryPeople(ids ? people.filter(person => ids.has(person.id)) : people, query, sort); },
    [people, query, sort, filteredIds],
  );
  const children = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of people)
      for (const id of p.parents) counts.set(id, (counts.get(id) || 0) + 1);
    return counts;
  }, [people]);
  return (
    <section className="people-directory">
      <header>
        <div>
          <h1>
            Люди <small>{list.length}</small>
          </h1>
        </div>
        <div className="people-directory-actions">
          <label>
            <span>Порядок</span>
            <select
              aria-label="Порядок"
              value={sort}
              onChange={(e) => setSort(e.target.value as PeopleSort)}
            >
              <option value="name">Фамилия: А — Я</option>
              <option value="name-desc">Фамилия: Я — А</option>
              <option value="birth">Рождение: раньше → позже</option>
              <option value="birth-desc">Рождение: позже → раньше</option>
              <option value="death">По году смерти</option>
            </select>
          </label>
        </div>
      </header>
      <PeopleFilterBuilder people={people} revision={revision} personal={personal} onResults={setFilteredIds} />
      <div className="directory-columns" aria-hidden="true">
        <span>Человек</span>
        <span>Годы жизни</span>
        <span>Места</span>
        <span>Семья</span>
      </div>
      <ul>
        {list.slice(0, limit).map((p) => {
          const count = children.get(p.id) || 0,
            life = directoryYears(p);
          return (
            <li key={p.id}>
              <ArchiveLink
                className="directory-person"
                href={scopedArchivePath(
                  archiveTargetPath({ kind: "person", id: p.id }),
                )}
                onNavigate={() => onSelect(p.id)}
              >
                <span className="directory-name">
                  <Avatar person={p} />
                  <span>
                    <b>{fullName(p)}</b>
                    {p.maidenName && (
                      <small>При рождении: {p.maidenName}</small>
                    )}
                  </span>
                </span>
                <span className="directory-years">{life}</span>
                <span className="directory-places">
                  {p.birthPlace && (
                    <small>
                      <MapPin size={12} />
                      {p.birthPlace}
                    </small>
                  )}
                  {p.deathPlace && p.deathPlace !== p.birthPlace && (
                    <small>Место смерти: {p.deathPlace}</small>
                  )}
                </span>
                <span className="directory-family">
                  {count > 0 && (
                    <small>
                      {count} {plural(count, "ребёнок", "ребёнка", "детей")}
                    </small>
                  )}
                  {p.parents.length > 0 && (
                    <small>
                      {p.parents.length === 2
                        ? "Родители указаны"
                        : "Указан родитель"}
                    </small>
                  )}
                </span>
                <ChevronRight className="directory-arrow" size={17} />
              </ArchiveLink>
              <BookmarkButton target={{ kind: "person", id: p.id }} />
            </li>
          );
        })}
      </ul>
      {list.length > limit && <LoadMore onMore={more} />}
      {!list.length && (
        <p className="directory-empty">
          {query
            ? "По вашему запросу никто не найден. Попробуйте фамилию при рождении или место."
            : "Здесь появятся участники семейного архива."}
        </p>
      )}
    </section>
  );
}
