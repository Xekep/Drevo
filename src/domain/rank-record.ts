import type { Person, PersonEvent } from "./types.ts";

export const rankEras = {
  ussr: "СССР",
  empire: "Российская империя",
  russia: "Российская Федерация",
} as const;

export const rankStatuses = {
  liable: "Военнообязанный",
  reserve: "В запасе",
  retired: "В отставке",
  serving: "На службе",
} as const;

export function rankStatusLabel(key: keyof typeof rankStatuses, sex: Person["sex"]) {
  if (key === "liable" && sex === "f") return "Военнообязанная";
  return rankStatuses[key];
}

export function rankDetails(event: PersonEvent, sex: Person["sex"]) {
  return [event.rankEra && rankEras[event.rankEra],
    event.rankStatus && rankStatusLabel(event.rankStatus, sex)].filter(Boolean).join(" · ");
}
