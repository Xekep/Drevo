import { rankEras, rankStatuses } from "./rank-record.ts";
import type { PersonEvent } from "./types.ts";
import { validDate, dateBound, safeUrl, normalizeDateInput } from "./dates.ts";
import { validCalendarPair, validByzantinePair } from "./calendar-dates.ts";
import { validSourceRepository } from "./source-repository.ts";
export const EVENT_NAMES: Record<PersonEvent["type"], string> = {
  residence: "Проживание",
  move: "Переезд",
  education: "Учёба",
  work: "Работа",
  military: "Военная служба",
  rank: "Воинское звание",
  marriage: "Брак",
  divorce: "Развод",
  baptism: "Крещение",
  burial: "Захоронение",
  other: "Другое событие",
};
/** Only one parsed date can carry evidence for its precise current wording. */
export function claimableEventDate(event: Pick<PersonEvent, "date" | "endDate" | "dateText">): string | undefined {
  if (!event.date || event.endDate || event.dateText) return undefined;
  try { return normalizeDateInput(event.date); } catch { return undefined; }
}
export function eventHasEvidence(event: PersonEvent): boolean {
  return [event.sources, event.dateClaim?.sources, event.placeClaim?.sources,
    ...(event.alternatives || []).map((item) => item.sources)]
    .some((sources) => !!sources?.length);
}

/** Only explicitly labelled legacy notes can be migrated automatically.
 * Unlabelled descriptions might be stories, not study programmes. */
export function migrateLegacyEducationEvent(event: PersonEvent): PersonEvent {
  if (event.type !== "education" || event.educationField || !event.description)
    return event;
  const lines = event.description.split(/\r?\n/);
  const index = lines.findIndex((line) =>
    /^\s*(?:специальность|направление(?:\s+(?:подготовки|обучения))?|профиль(?:\s+подготовки)?|образовательная\s+программа)\s*[:：–-]\s*\S+/i.test(line));
  if (index < 0) return event;
  const match = lines[index].match(/^\s*[^:：–-]+[:：–-]\s*(.+?)\s*$/);
  if (!match || match[1].length > 1000) return event;
  const remaining = lines.filter((_line, position) => position !== index).join("\n").trim();
  return { ...event, educationField: match[1], description: remaining || undefined };
}

/** Retyping changes what the event asserts; its old evidence and imported
 * GEDCOM tag cannot describe the new event. The caller must tell the editor. */
export function retypeEvent(event: PersonEvent, type: PersonEvent["type"]) {
  if (event.type === type) return { event, removedDetails: false };
  const removedDetails = eventHasEvidence(event) || !!(event.dateClaim ||
    event.placeClaim || event.alternatives?.length || event.gedcomTag);
  return { event: { ...event, type, gedcomTag: undefined, sources: undefined,
    dateClaim: undefined, placeClaim: undefined, alternatives: undefined,
    educationField: undefined, educationQualification: undefined, educationStatus: undefined,
    organization: undefined, position: undefined, militaryUnit: undefined,
    militaryRank: undefined, rankEra: undefined, rankStatus: undefined, moveFrom: undefined },
  removedDetails };
}
export function validateEvents(events: unknown): void {
  if (events === undefined) return;
  if (!Array.isArray(events) || events.length > 200)
    throw new Error("Допустимо не более 200 событий у человека");
  const ids = new Set<string>();
  for (const e of events as PersonEvent[]) {
    if (
      !e ||
      typeof e.id !== "string" ||
      !e.id ||
      e.id.length > 100 ||
      ids.has(e.id) ||
      !Object.hasOwn(EVENT_NAMES, e.type)
    )
      throw new Error("Некорректное событие человека");
    ids.add(e.id);
    if (
      e.gedcomTag !== undefined &&
      (typeof e.gedcomTag !== "string" ||
        !/^[A-Z_][A-Z_0-9]{0,30}$/.test(e.gedcomTag))
    )
      throw new Error("Некорректный тип исходного события");
    for (const key of ["title", "dateText", "place", "description", "educationField",
      "educationQualification", "organization", "position", "militaryUnit",
      "militaryRank", "moveFrom"] as const)
      if (
        e[key] !== undefined &&
        (typeof e[key] !== "string" ||
          e[key].length > (key === "description" ? 10000 : 1000))
      )
        throw new Error("Проверьте описание события");
    if (e.type === "rank" && !e.title?.trim())
      throw new Error("Укажите воинское звание или чин");
    if ((e.rankEra !== undefined && (e.type !== "rank" || typeof e.rankEra !== "string" || !Object.hasOwn(rankEras, e.rankEra))) ||
      (e.rankStatus !== undefined && (e.type !== "rank" || typeof e.rankStatus !== "string" || !Object.hasOwn(rankStatuses, e.rankStatus))))
      throw new Error("Проверьте период и статус воинского звания");
    if ((e.educationStatus !== undefined &&
        !["completed", "ongoing", "unfinished"].includes(e.educationStatus)) ||
      (e.type !== "education" && (e.educationField !== undefined ||
        e.educationQualification !== undefined || e.educationStatus !== undefined)) ||
      (e.type !== "work" && (e.organization !== undefined || e.position !== undefined)) ||
      (e.type !== "military" && (e.militaryUnit !== undefined || e.militaryRank !== undefined)) ||
      (e.type !== "move" && e.moveFrom !== undefined))
      throw new Error("Проверьте дополнительные поля события");
    for (const value of [e.date, e.endDate])
      if (
        value !== undefined &&
        (!validDate(value) || value > new Date().toISOString().slice(0, 10))
      )
        throw new Error("Проверьте дату события");
    if (!validCalendarPair(e.date, e.dateJulian) ||
        !validCalendarPair(e.endDate, e.endDateJulian) ||
        !validByzantinePair(e.date, e.dateJulian, e.dateByzantine) ||
        !validByzantinePair(e.endDate, e.endDateJulian, e.endDateByzantine))
      throw new Error("Дата события по старому стилю не соответствует новому.");
    if (
      e.date &&
      e.endDate &&
      dateBound(e.endDate, true) < dateBound(e.date, false)
    )
      throw new Error("Конец периода раньше его начала");
    const location = e.location;
    if (
      location !== undefined &&
      (!location ||
        typeof location.place !== "string" ||
        !location.place.trim() ||
        location.place.length > 1000 ||
        !Number.isFinite(location.lat) ||
        !Number.isFinite(location.lon) ||
        Math.abs(location.lat) > 90 ||
        Math.abs(location.lon) > 180 ||
        (location.label !== undefined &&
          (typeof location.label !== "string" || location.label.length > 1000)))
    )
      throw new Error("Проверьте точку события на карте");
    if (e.sources !== undefined) {
      if (!Array.isArray(e.sources) || e.sources.length > 50)
        throw new Error("Слишком много источников события");
      for (const s of e.sources)
        if (
          !s ||
          (s.catalogId !== undefined && (typeof s.catalogId !== "string" ||
            !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(s.catalogId))) ||
          !validSourceRepository(s) ||
          ![s.title, s.type, s.reference].every(
            (v) => typeof v === "string" && v.length <= 5000,
          ) ||
          (s.note !== undefined &&
            (typeof s.note !== "string" || s.note.length > 10000)) ||
          (s.url !== undefined &&
            (typeof s.url !== "string" ||
              !/^https?:\/\//i.test(s.url) ||
              !safeUrl(s.url))) ||
          (s.documentId !== undefined &&
            (typeof s.documentId !== "string" ||
              !/^[a-f0-9-]{36}$/i.test(s.documentId))) ||
          (s.documentPage !== undefined &&
            (!s.documentId ||
              !Number.isInteger(s.documentPage) ||
              s.documentPage < 1 ||
              s.documentPage > 2000))
        )
          throw new Error("Проверьте источник события");
    }
  }
}
