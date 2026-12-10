import { branchRootKey } from "../domain/access.ts";
import { publicPersonId } from "./public-person-id.ts";

export function checkedBranchRootIds(input: unknown): string[] {
  if (!Array.isArray(input) || input.length > 100 || !input.every(publicPersonId) ||
      new Set(input).size !== input.length)
    throw new Error("Укажите до 100 разных людей для дополнительных ветвей");
  return [...input].sort();
}

/** JSONB arrives as an array through pg; SQLite stores the same JSON as text. */
export function storedBranchRootIds(value: unknown): string[] {
  const ids: unknown = typeof value === "string" ? JSON.parse(value) : value ?? [];
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string"))
    throw new Error("Некорректные данные доступа к ветвям");
  return ids;
}

export function storedBranchRootKey(value: unknown) {
  return branchRootKey(storedBranchRootIds(value));
}
