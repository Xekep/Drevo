import assert from "node:assert/strict";
import test from "node:test";
import { analyzeKinship } from "../src/domain/kinship-analysis.ts";
import { edgeLabel } from "../src/domain/kinship.ts";
import { personRelatives } from "../src/domain/person-relatives.ts";
import { kinshipGraphs, kinshipPerson } from "./fixtures/kinship-graphs.ts";

test("подписи родственников сохраняют порядок и совпадают с попарным анализом", () => {
  for (const { people, links, unions } of kinshipGraphs()) {
    for (const person of people) {
      const expected = people.flatMap((other) => {
        const pair = links.filter((link) =>
          (link.from === person.id && link.to === other.id) ||
          (link.to === person.id && link.from === other.id),
        );
        const related = pair.length || person.parents.includes(other.id) ||
          person.spouses.includes(other.id) || other.spouses.includes(person.id) ||
          other.parents.includes(person.id) ||
          (person.id !== other.id && other.parents.some(id => person.parents.includes(id)));
        if (!related) return [];
        return [{
          person: other,
          label: analyzeKinship(person, other, people, links, unions).roles?.[1].term ||
            edgeLabel(person, other, links),
          links: pair,
        }];
      });
      assert.deepEqual(personRelatives(person, people, links, unions), expected);
    }
  }
});

test("карточка не выводит посторонних и учитывает дату подтверждения брака", () => {
  const a = kinshipPerson("a"), b = kinshipPerson("b", [], "f");
  assert.deepEqual(personRelatives(a, [a, b]), []);
  a.spouses.push("b");
  b.spouses.push("a");
  const label = (day: string) => personRelatives(a, [a, b], [], [{
    id: "marriage", participants: ["a", "b"], type: "marriage",
    ongoing: { date: "2000-01-01" },
  }], day)[0].label;
  assert.equal(label("2000-01-01"), "жена");
  assert.notEqual(label("2000-01-02"), "жена");
});
