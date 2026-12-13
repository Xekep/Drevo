import type { AwardDefinition } from "../types.ts";
import { FOREIGN_AWARDS } from "./foreign.ts";
import { RUSSIAN_DEPARTMENTAL_AWARDS, RUSSIAN_STATE_AWARDS } from "./russia.ts";
import { USSR_AWARDS } from "./ussr.ts";
import { withAwardVisual } from "./visuals.ts";

const RAW_AWARD_CATALOG: AwardDefinition[] = [
  ...USSR_AWARDS,
  ...RUSSIAN_STATE_AWARDS,
  ...RUSSIAN_DEPARTMENTAL_AWARDS,
  ...FOREIGN_AWARDS,
  {
    id: "sus-title-veteran-labour",
    country: "SUS",
    countryName: "СУС · Новоуральск",
    kind: "title",
    level: "organisation",
    name: "Ветеран труда Среднеуральского управления строительства",
    issuer: "Среднеуральское управление строительства",
    description: "Почётное звание Среднеуральского управления строительства.",
    aliases: ["Ветеран труда СУС", "Ветеран СУС", "Почётное звание «Ветеран труда Среднеуральского управления строительства»"],
    tags: ["знак", "строитель", "Новоуральск", "Свердловск-44", "СУС"],
    imageStatus: "illustration",
    image: {
      src: "/awards/sus/veteran-labour.png",
      sourcePage: "https://pubsrv.uraic.ru/pressa/neiva/2014/neiva_53.pdf#page=2",
      license: "Условная эмблема для Древа",
    },
  },
];

export const AWARD_CATALOG: AwardDefinition[] = RAW_AWARD_CATALOG.map(withAwardVisual);

const BY_ID = new Map(AWARD_CATALOG.map((award) => [award.id, award]));

export const getAwardDefinition = (id?: string) => (id ? BY_ID.get(id) : undefined);

const ROMAN_DEGREE: Record<string, string> = { i: "1", ii: "2", iii: "3", "1": "1", "2": "2", "3": "3" };

/**
 * Границы именно наградных систем, а не существования территории/народа.
 * Нужны как дополнительный предохранитель, когда у награды нет собственного
 * discontinuedAt/establishedAt или одинаковые названия встречаются в разных странах.
 */
const AWARD_SYSTEM_YEAR_BOUNDS: Record<string, { from?: number; to?: number }> = {
  USSR: { from: 1922, to: 1991 },
  RU: { from: 1992 },
  DDR: { from: 1949, to: 1990 },
  CS: { from: 1918, to: 1992 },
  MN: { from: 1924 },
  PL: { from: 1918 },
};

export function normalizeAwardName(value: string) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("ru-RU")
    .replace(/ё/g, "е")
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/(\d+)\s*-?\s*лет(?:ия|ие|ию|ний|няя)?/gu, "$1 лет")
    .replace(/[«»„“”'"`]/g, "")
    .replace(/\bгг?\.?\b/gu, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function withoutAwardKind(value: string) {
  return normalizeAwardName(value)
    .replace(/^(?:государственная )?(?:юбилейная |памятная )?(?:медаль|орден|крест) /, "")
    .replace(/^знак отличия(?: в труде)? /, "")
    .replace(/^нагрудный знак /, "")
    .trim();
}

function extractDegree(value: string) {
  const normalized = normalizeAwardName(value);
  const numeric = normalized.match(/(?:^| )(i{1,3}|[123]) (?:степени|степень)(?: |$)/);
  if (numeric) return ROMAN_DEGREE[numeric[1]];
  if (/\bперв(?:ой|ая) степени\b/.test(normalized)) return "1";
  if (/\bвтор(?:ой|ая) степени\b/.test(normalized)) return "2";
  if (/\bтреть(?:ей|я) степени\b/.test(normalized)) return "3";
  return undefined;
}

function removeDegree(value: string) {
  return normalizeAwardName(value)
    .replace(/(?:^| )(?:i{1,3}|[123]) (?:степени|степень)(?: |$)/, " ")
    .replace(/(?:^| )(?:первой|второй|третьей) степени(?: |$)/, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function activeInYear(award: AwardDefinition, year?: string) {
  if (!year || !/^\d{4}$/.test(year)) return true;
  const y = Number(year);
  const systemBounds = AWARD_SYSTEM_YEAR_BOUNDS[award.country];

  if (systemBounds?.from && y < systemBounds.from) return false;
  if (systemBounds?.to && y > systemBounds.to) return false;
  if (award.establishedAt && Number(award.establishedAt.slice(0, 4)) > y) return false;
  if (award.discontinuedAt && Number(award.discontinuedAt.slice(0, 4)) < y) return false;
  return true;
}

function matchesName(award: AwardDefinition, base: string, compactBase: string) {
  return [award.name, ...(award.aliases || [])].some((candidate) => {
    const normalized = removeDegree(candidate);
    return normalized === base || withoutAwardKind(normalized) === compactBase;
  });
}

function resolvedDegree(award: AwardDefinition, name: string, degreeId?: string) {
  return award.degrees?.find((item) =>
    item.id === degreeId || item.aliases?.some((alias) => normalizeAwardName(name).includes(normalizeAwardName(alias))),
  );
}

/**
 * Auto-links only an unambiguous catalogue meaning. Year always participates in
 * resolution when present: it filters both the lifetime of the concrete award
 * and the lifetime of its award system/country. A stored exact awardDefinitionId
 * is preferred only while it remains compatible with the entered year.
 */
export function resolveAwardName(name: string, year?: string, preferredAwardId?: string) {
  const degreeId = extractDegree(name);
  const base = removeDegree(name);
  const compactBase = withoutAwardKind(base);
  if (!compactBase) return undefined;

  let matches = AWARD_CATALOG.filter((award) => matchesName(award, base, compactBase));

  if (year) {
    matches = matches.filter((award) => activeInYear(award, year));
  }

  if (preferredAwardId) {
    const preferred = matches.find((award) => award.id === preferredAwardId);
    if (preferred) {
      return { award: preferred, degreeId: resolvedDegree(preferred, name, degreeId)?.id };
    }
  }

  if (matches.length !== 1) return undefined;

  const award = matches[0];
  return { award, degreeId: resolvedDegree(award, name, degreeId)?.id };
}

export function searchAwards(query: string) {
  const terms = normalizeAwardName(query).split(" ").filter(Boolean);
  if (!terms.length) return AWARD_CATALOG;
  return AWARD_CATALOG.filter((award) => {
    const haystack = normalizeAwardName([
      award.name,
      ...(award.aliases || []),
      ...award.tags,
      award.countryName,
      award.issuer || "",
    ].join(" "));
    return terms.every((term) => haystack.includes(term));
  });
}
