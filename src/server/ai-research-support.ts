import type { ResearchAnswerReference as AnswerReference } from "../domain/research-answer.ts";
import type { IncomingMessage } from "node:http";
import type { ArchiveUser } from "../domain/access.ts";
import { isArchiveOwner } from "../domain/access.ts";
import { fullName } from "../domain/dates.ts";
import { PEOPLE_FILTER_SCHEMA } from "../domain/research-people-filter.ts";
import type { Family } from "../domain/types.ts";
import { archiveTargetPath } from "../domain/archive-links.ts";
import { type ResearchGraph } from "./research-pdf.ts";

export type ToolCall = {
  id: string;
  type?: string;
  function: { name: string; arguments: string };
};
export type ModelMessage = {
  role: string;
  content?:
    | string
    | null
    | Array<
        | { type: "text"; text: string }
        | {
            type: "image_url";
            image_url: { url: string };
          }
      >;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};
export type ModelUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
};
export type ModelResponse = {
  choices?: Array<{ message?: ModelMessage }>;
  error?: { message?: string };
  usage?: ModelUsage;
};

export function requesterPromptContext(user: ArchiveUser, family: Family) {
  if (!user.personId) return "";
  const person = family.people.find(
    (candidate) => candidate.id === user.personId,
  );
  if (!person) return "";
  return `Сейчас к тебе обращается ${fullName(person)} (personId: ${person.id}) — этот человек привязан к текущему аккаунту. Слова «я», «мои родственники», «мои предки» и подобные формулировки относятся к нему.`;
}

export function requesterAccessContext(user: ArchiveUser, canPropose: boolean) {
  const readScope =
    !isArchiveOwner(user) && user.treeAccess === "common_ancestors"
      ? "Пользователь видит свою кровную ветвь и ветви людей, которых владелец выбрал дополнительно. В этих ветвях доступны кровные родственники, непосредственные вторые родители кровных потомков (включая родителей без брака) и партнёры кровных родственников. Также доступны кровные родственники собственных супругов или партнёров пользователя. Само по себе включение второго родителя или партнёра в ветвь не открывает его родню и не доказывает кровное родство с пользователем. Доступны также собственные добавленные карточки и связанные с доступными людьми фотографии. Скрытых данных в инструментах нет; не предполагай их существование и не пытайся их раскрыть. Если поиск пуст, говори «не найдено в доступной вам части архива», а не «такого человека в архиве нет»."
      : "Пользователю доступен весь семейный архив.";
  if (!canPropose)
    return user.role === "reader"
      ? `${readScope} У пользователя доступ только для чтения — и у тебя, и в интерфейсе. Не предлагай сохранить, создать или изменить данные, не советуй нажать кнопку редактирования: она ему недоступна. Для изменения данных нужно обратиться к администратору.`
      : `${readScope} Предложения изменений через ИИ отключены для этой роли. Не обещай создать или изменить данные через чат. Права пользователя в обычном интерфейсе архива сохраняются.`;
  if (isArchiveOwner(user))
    return `${readScope} Пользователь может подтверждать изменения любых объектов архива.`;
  return `${readScope} Пользователь может создавать новые карточки, но редактировать и связывать только созданные им объекты. Сервер отдельно проверяет право на каждое предложение.`;
}
export type ResearchMetrics = {
  providerCalls: number;
  agentIterations: number;
  compactionAvailable: boolean | null;
  toolCallCount: number;
  cachedTokens: number;
  responseId: string;
  inputTokens: number;
  outputTokens: number;
  models: Map<
    string,
    {
      providerCalls: number;
      inputTokens: number;
      outputTokens: number;
    }
  >;
};

export function recordModelCall(metrics: ResearchMetrics, model: string) {
  metrics.providerCalls++;
  const current = metrics.models.get(model) || {
    providerCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  current.providerCalls++;
  metrics.models.set(model, current);
}

export function recordModelTokens(
  metrics: ResearchMetrics,
  model: string,
  inputTokens: number,
  outputTokens: number,
) {
  metrics.inputTokens += inputTokens;
  metrics.outputTokens += outputTokens;
  const current = metrics.models.get(model) || {
    providerCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
  };
  current.inputTokens += inputTokens;
  current.outputTokens += outputTokens;
  metrics.models.set(model, current);
}

export function modelUsage(metrics: ResearchMetrics) {
  return [...metrics.models].map(([model, usage]) => ({
    model,
    providerCalls: usage.providerCalls,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.inputTokens + usage.outputTokens,
  }));
}

export const CREATE_PDF_TOOL = {
  name: "create_pdf",
  description:
    "Создать PDF из подготовленного Markdown только по просьбе пользователя. Передай заголовок и проверенное содержимое с таблицами и графиками при необходимости. Поддерживаются блоки Mermaid graph/flowchart, pie и xychart. includeArchiveGraph=true добавляет схему всего доступного архива из реальных данных; включай только если нужна именно такая схема. Для экспорта текущего вида древа используй prepare_archive_export. Не помещай в документ данные, которые не доступны пользователю.",
  inputSchema: {
    type: "object",
    properties: {
      title: { type: "string", minLength: 1, maxLength: 160 },
      content: { type: "string", minLength: 1, maxLength: 30000 },
      includeArchiveGraph: { type: "boolean", description: "Добавить схему всего доступного архива, не только видимых карточек. По умолчанию false. Не включать для обычного текстового отчёта или графика статистики." },
    },
    required: ["title", "content"],
    additionalProperties: false,
  },
} as const;

export const ANALYZE_PHOTO_TOOL = {
  name: "analyze_photo",
  description:
    "Передать доступную фотографию модели для визуального анализа по просьбе пользователя. Сначала найди photoId через search_photos или get_photo. Описывай только видимое, не устанавливай личности неизвестных людей по лицу и отделяй наблюдения от гипотез.",
  inputSchema: {
    type: "object",
    properties: {
      photoId: { type: "string", minLength: 1, maxLength: 200 },
      question: { type: "string", maxLength: 2000 },
    },
    required: ["photoId"],
    additionalProperties: false,
  },
} as const;

function toolObject(value: unknown, keys: readonly string[]) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key)))
    throw new Error("Некорректные параметры инструмента");
  return value as Record<string, unknown>;
}

export function pdfToolArguments(value: unknown) {
  const raw = toolObject(value, ["title", "content", "includeArchiveGraph"]);
  if (typeof raw.title !== "string" || !raw.title.trim() || raw.title.length > 160 ||
      typeof raw.content !== "string" || !raw.content.trim() || raw.content.length > 30000 ||
      (raw.includeArchiveGraph !== undefined && typeof raw.includeArchiveGraph !== "boolean"))
    throw new Error("Укажите заголовок до 160 символов, содержимое до 30000 символов и корректный признак схемы");
  return { title: raw.title.trim(), content: raw.content.trim(), includeArchiveGraph: raw.includeArchiveGraph === true };
}

export function photoAnalysisArguments(value: unknown) {
  const raw = toolObject(value, ["photoId", "question"]);
  if (typeof raw.photoId !== "string" || !raw.photoId.trim() || raw.photoId.length > 200 ||
      /[\p{Cc}]/u.test(raw.photoId) ||
      (raw.question !== undefined && (typeof raw.question !== "string" || raw.question.length > 2000)))
    throw new Error("Укажите идентификатор фотографии и вопрос до 2000 символов");
  return { photoId: raw.photoId.trim(), question: raw.question as string | undefined };
}

export const RESEARCH_RESOURCES_TOOL = {
  name: "find_research_resources",
  description:
    "Найти внешние сайты в редактируемом каталоге, в том числе по названию места и тексту описания. Передай поисковый запрос; категория необязательна. Результат содержит не более пяти ссылок. Ссылки не подтверждают факты архива.",
  inputSchema: {
    type: "object",
    properties: {
      category: { type: "string", minLength: 1, maxLength: 100 },
      query: { type: "string", maxLength: 200 },
    },
    required: ["query"],
    additionalProperties: false,
  },
} as const;

export const CONTROL_VIEW_TOOL = {
  name: "control_archive_view",
  description:
    "Управлять интерфейсом только по явной просьбе пользователя. enable_manual_layout включает ручную горизонтальную расстановку карточек и супружеских групп на компьютере в обычном 2D-древе, disable_manual_layout выключает её, сохраняя текущую композицию для PDF. Это не автоматическая оптимизация и не изменение записей. filter_by_criteria применяет те же criteria и mode, что query_people, ко всему доступному древу на сервере; не перечисляй ID и не запрашивай страницы list_people. Поддерживает поля и группы allOf/anyOf/noneOf. mode=exclude сохраняет всех, кроме совпавших: живых и людей с неизвестным возрастом смерти тоже. Команда фильтра завершается готовым подтверждением приложения; выполняй её после нужного анализа. focus_people перемещает камеру; filter_surname показывает фамильную группу после get_surname_group; filter_people строит временное древо из отдельных проверенных personIds; hide_review_people скрывает карточки needsReview. open_person и open_photo открывают карточки; zoom_in и zoom_out меняют масштаб.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        type: "string",
        description: "recalculate_layout заново рассчитывает расположение текущего 2D-древа с учётом всех активных фильтров и свёрнутых ветвей, без использования прежних координат. exclude_branch скрывает только найденного человека (personId) и его записанных предков/потомков (direction), без удаления и фильтра по фамилии. optimize_layout запускает оптимизацию текущей 2D-раскладки: goal=routing распутывает связи, goal=compact размещает карточки плотнее, сокращая горизонтальные промежутки между семьями. Размер карточек и поколения сохраняются. Без координат, изменения людей или связей. filter_surname только показывает фамильную группу, не исключает её.",
        enum: [
          "focus_people",
          "filter_surname",
          "filter_people",
          "filter_by_criteria",
          "exclude_branch",
          "optimize_layout",
          "recalculate_layout",
          "enable_manual_layout",
          "disable_manual_layout",
          "hide_review_people",
          "open_person",
          "open_photo",
          "zoom_in",
          "zoom_out",
        ],
      },
      personIds: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 200 },
        minItems: 1,
        maxItems: 300,
      },
      personId: { type: "string", minLength: 1, maxLength: 200 },
      direction: { type: "string", enum: ["ancestors", "descendants", "self"], description: "Для exclude_branch: скрыть найденного человека вместе с записанными предками, потомками или только его. Не фамильную группу." },
      goal: { type: "string", enum: ["routing", "compact"], description: "Для optimize_layout: compact только по просьбе сделать плотнее/компактнее, уменьшить пустоты между карточками; routing — обычная оптимизация связей. Это геометрия, не зум и не уменьшение шрифта или портретов." },
      photoId: { type: "string", minLength: 1, maxLength: 200 },
      surname: { type: "string", minLength: 2, maxLength: 100 },
      label: { type: "string", minLength: 1, maxLength: 100 },
      mode: { type: "string", enum: ["include", "exclude"], description: "Для filter_by_criteria: сузить текущий показ до совпавших или исключить совпавших из текущего показа. Прежние фильтры, свёрнутые ветви и опорный человек сохраняются." },
      criteria: PEOPLE_FILTER_SCHEMA,
    },
    required: ["action"],
    additionalProperties: false,
  },
} as const;

/** The model chooses a reversible action; code validates its contract and context,
 * not the wording of the user's request. Data mutation remains proposal-only. */
export function viewControlArguments(value: unknown, view: string) {
  if (!view) throw new Error("Контекст интерфейса недоступен");
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Некорректные параметры управления видом");
  const args = value as Record<string, unknown>;
  const schema = CONTROL_VIEW_TOOL.inputSchema;
  if (Object.keys(args).some(key => !Object.hasOwn(schema.properties, key)) ||
      typeof args.action !== "string" || !(schema.properties.action.enum as readonly string[]).includes(args.action))
    throw new Error("Неизвестное действие или параметр управления видом");
  if (["optimize_layout", "recalculate_layout", "enable_manual_layout", "disable_manual_layout", "exclude_branch", "zoom_in", "zoom_out"].includes(args.action) && view !== "tree")
    throw new Error("Откройте раздел «Древо» для этого действия");
  for (const [key, minimum, maximum] of [["personId", 1, 200], ["photoId", 1, 200], ["surname", 2, 100], ["label", 1, 100]] as const) {
    const text = args[key];
    if (text !== undefined && (typeof text !== "string" || text.trim().length < minimum || text.length > maximum || /[\p{Cc}]/u.test(text)))
      throw new Error("Некорректный идентификатор или подпись действия");
  }
  if (args.personIds !== undefined && (!Array.isArray(args.personIds) || !args.personIds.length || args.personIds.length > 300 ||
      args.personIds.some(id => typeof id !== "string" || !id || id.length > 200 || /[\p{Cc}]/u.test(id))))
    throw new Error("Укажите от 1 до 300 идентификаторов людей");
  for (const key of ["goal", "direction", "mode"] as const)
    if (args[key] !== undefined && !(schema.properties[key].enum as readonly unknown[]).includes(args[key]))
      throw new Error("Неизвестная цель или область действия");
  return args;
}

export function recoverTextToolCalls(
  content: string,
  allowedNames: ReadonlySet<string>,
): ToolCall[] {
  const fenced = [...content.matchAll(/```[^\r\n]*\r?\n([\s\S]*?)```/g)],
    candidates = fenced.length ? fenced.map((match) => match[1]) : [content];
  if (candidates.length > 6) return [];
  const calls: ToolCall[] = [];
  for (const [index, candidate] of candidates.entries()) {
    try {
      const match = candidate
        .trim()
        .match(/^([a-z][a-z0-9_]*)\s*\(\s*([\s\S]*?)\s*\)\s*;?$/i);
      const split = candidate
        .trim()
        .match(/^([a-z][a-z0-9_]*)\s*\r?\n\s*(\{[\s\S]*\})\s*$/i);
      const parsed = match
        ? { name: match[1], parameters: JSON.parse(match[2]) }
        : split
          ? { name: split[1], parameters: JSON.parse(split[2]) }
          : JSON.parse(candidate.trim());
      if (
        !parsed ||
        typeof parsed !== "object" ||
        Array.isArray(parsed) ||
        typeof parsed.name !== "string" ||
        !allowedNames.has(parsed.name) ||
        !parsed.parameters ||
        typeof parsed.parameters !== "object" ||
        Array.isArray(parsed.parameters)
      )
        return [];
      calls.push({
        id: `recovered-tool-${index}`,
        type: "function",
        function: {
          name: parsed.name,
          arguments: JSON.stringify(parsed.parameters),
        },
      });
    } catch {
      return [];
    }
  }
  return calls;
}

export function containsInternalToolText(
  content: string,
  allowedNames: ReadonlySet<string>,
) {
  if (
    /["']name["']\s*:\s*["'][a-z][a-z0-9_]*["']\s*,\s*["']parameters["']\s*:/i.test(
      content,
    ) ||
    /<\s*\/?\s*tool_call\b|<\s*function\s*=|<\s*parameter\s*=/i.test(content) ||
    /\b(?:get|find|search|list|propose|control)_[a-z0-9_]+\s*\(\s*\{/i.test(
      content,
    )
  )
    return true;
  return [...allowedNames].some((name) =>
    new RegExp(
      `\\b${name}\\s*(?:\\(|\\r?\\n\\s*\\{)|["']name["']\\s*:\\s*["']${name}["']`,
      "i",
    ).test(content),
  );
}

export function containsInternalSelectionText(content: string) {
  return /(?:Уточнение к предыдущему вопросу: речь о|Выбран человек:|Пользователь уточнил, что в предыдущем вопросе|Идентификатор карточки для инструментов|\bpersonId\s*:)/iu.test(
    content,
  );
}

export function archiveGraph(family: Family): ResearchGraph {
  const ids = new Set(family.people.map((person) => person.id));
  const spouses = new Set<string>();
  const edges: ResearchGraph["edges"] = [];
  for (const person of family.people) {
    for (const parentId of person.parents)
      if (ids.has(parentId))
        edges.push({ from: parentId, to: person.id, type: "parent" });
    for (const spouseId of person.spouses)
      if (ids.has(spouseId)) {
        const [from, to] = [person.id, spouseId].sort(),
          key = `${from}\0${to}`;
        if (!spouses.has(key)) {
          spouses.add(key);
          edges.push({ from, to, type: "spouse" });
        }
      }
  }
  for (const link of family.links || [])
    if (ids.has(link.from) && ids.has(link.to))
      edges.push({ from: link.from, to: link.to, type: link.type });
  return {
    nodes: family.people.map((person) => ({
      id: person.id,
      name: fullName(person),
      birth: person.birth,
      death: person.death,
    })),
    edges,
  };
}

export function researchToolStatus(name: string) {
  const labels: Record<string, string> = {
    get_current_time: "Уточняю текущую дату и время…",
    run_code_interpreter: "Выполняю расчёт в Python…",
    read_chat_attachments: "Открываю библиотеку вложений…",
    get_archive_insights: "Собираю статистику и факты архива…",
    get_distribution_statistics:
      "Считаю распределение и энтропию по доступным данным…",
    get_lifespan_statistics: "Считаю продолжительность жизни и проверяю даты…",
    find_missing_data: "Ищу пробелы в карточках людей…",
    find_inconsistencies: "Проверяю противоречия в данных…",
    find_possible_duplicates: "Проверяю похожие карточки…",
    get_research_backlog: "Составляю дальнейшие шаги исследования…",
    get_genealogy_graph: "Строю схему родственных связей…",
    get_surname_group: "Проверяю фамилии при рождении и связи родни…",
    get_evidence_coverage: "Сверяю записи с прикреплёнными источниками…",
    find_evidence_gaps: "Ищу записи без прикреплённых источников…",
    search_people: "Ищу людей в архиве…",
    query_events: "Отбираю записанные события…",
    query_places: "Проверяю места и связанные события…",
    get_event: "Проверяю событие и его источники…",
    query_people: "Отбираю и считаю людей по условиям…",
    list_people: "Составляю список людей…",
    get_sources: "Изучаю указанные источники…",
    web_search: "Поиск в интернете…",
    find_research_resources: "Подбираю подходящие сайты для поиска…",
    analyze_photo: "Изучаю фотографию…",
    create_pdf: "Готовлю PDF и приложения…",
  };
  return labels[name] || "Проверяю связанные сведения в архиве…";
}

export function humanizeResearchAnswer(
  answer: string,
  people: Map<string, string>,
  photos: Map<string, string>,
) {
  const labels = [
    ...[...people].map(([id, label]) => ({ id, label, kind: "person" })),
    ...[...photos].map(([id, label]) => ({ id, label, kind: "photo" })),
  ].sort((left, right) => right.id.length - left.id.length);
  return answer
    .split(/(\[\[(?:person|choose-person|photo):[^\]]+\]\]|```[\s\S]*?```)/g)
    .map((segment, index) => {
      if (index % 2) return segment;
      let text = segment.replace(
        /\s*\(\s*(?:personId|photoId)\s*:\s*[^)]+\)/giu,
        "",
      );
      text = text.replace(/\b(?:personId|photoId)\s*[:=]\s*[^\s,;]+/giu, "");
      text = text.replace(
        /\s*\((?:код|тип)\s+[`«"']?half_or_unknown[`»"']?\)/giu,
        "",
      );
      text = text.replace(
        /`?\bhalf_or_unknown\b`?/gu,
        "один общий известный родитель; полнота родства не установлена",
      );
      text = text.replace(
        /(?:фотографи[яюи]|снимок)\s+с\s+идентификатором\s+/giu,
        "",
      );
      for (const { id, label, kind } of labels)
        if (id && text.includes(id))
          text = text.replaceAll(
            new RegExp(
              `(?<![\\p{L}\\p{N}_-])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`,
              "gu",
            ),
            () => (kind === "photo" ? `[[photo:${id}|${label}]]` : label),
          );
      text = text.replace(/(?:фотография|снимок)\s+(?=\[\[photo:)/giu, "");
      return text;
    })
    .join("");
}

export function markedPeopleLabel(count: number) {
  const lastTwo = count % 100,
    last = count % 10,
    noun =
      lastTwo >= 11 && lastTwo <= 14
        ? "человек"
        : last === 1
          ? "человек"
          : last >= 2 && last <= 4
            ? "человека"
            : "человек";
  return `${count} ${noun}`;
}

export function needsArchiveLookupRetry(request: string, answer: string) {
  const archiveQuestion =
      /(?:брат|сестр|двоюрод|троюрод|четвероюрод|пятиюрод|шестиюрод|семиюрод|восьмиюрод|девятиюрод|десятиюрод|родител|мат(?:ь|ери)|отец|отца|мам|пап|сын|доч|дет|супруг|муж|жен|родств|предк|потом|возраст|сколько[^?!\n]{0,80}лет|день\s+рожд|родил|умер|жил|фото|сним|источник|архив|древ|анализ|противореч|статист|пробел|неточност|дубл|сводк)/iu.test(
        request,
      ),
    unverifiedAbsence =
      /(?:в архиве|в базе).{0,40}(?:нет|не найден)|не удалось найти.{0,40}(?:человек|люд|данн)|нет данных/iu.test(
        answer,
      );
  return archiveQuestion || unverifiedAbsence;
}

export function estimateTokens(value: unknown) {
  const serialized =
    typeof value === "string" ? value : JSON.stringify(value ?? "");
  return Math.max(1, Math.ceil(serialized.length / 4));
}

export function usageTokens(usage: ModelUsage | undefined) {
  const input = usage?.prompt_tokens ?? usage?.input_tokens,
    output = usage?.completion_tokens ?? usage?.output_tokens;
  return {
    input:
      typeof input === "number" && Number.isFinite(input)
        ? Math.max(0, input)
        : undefined,
    output:
      typeof output === "number" && Number.isFinite(output)
        ? Math.max(0, output)
        : undefined,
  };
}

export async function readJson(req: IncomingMessage, limit = 64 * 1024) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RangeError("Request too large");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function collectPersonReferences(
  value: unknown,
  people: Map<string, string>,
  ids: Set<string>,
) {
  if (typeof value === "string") {
    if (people.has(value)) ids.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPersonReferences(item, people, ids);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const item of Object.values(value as Record<string, unknown>))
    collectPersonReferences(item, people, ids);
}

/** Display labels are not evidence of identity. Never trust a model-supplied
 * marker with a real but mismatched person ID: a clickable wrong person would
 * make the whole answer look authoritative. Match the archived full label,
 * or repair only an unambiguous label among already accessed records. */
export function repairArchiveMarkers(
  value: string,
  people: Map<string, string>,
  photos: Map<string, string>,
  referencedPeople: Set<string>,
  referencedPhotos: Set<string>,
) {
  const normalized = (label: string) =>
    label.normalize("NFC").replace(/\s+/gu, " ").trim().toLocaleLowerCase("ru");
  return value.replace(
    /\[\[(person|choose-person|photo):([^|\]\s]+)\|([^\]]+)\]\]/g,
    (_marker, kind: string, id: string, label: string) => {
      const records = kind === "photo" ? photos : people;
      const referenced = kind === "photo" ? referencedPhotos : referencedPeople;
      const canonical = records.get(id);
      if (canonical && normalized(canonical) === normalized(label))
        return `[[${kind}:${id}|${canonical}]]`;
      const exact = [...referenced].filter(
        candidate => normalized(records.get(candidate) || "") === normalized(label),
      );
      if (exact.length === 1) {
        const match = exact[0];
        return `[[${kind}:${match}|${records.get(match)}]]`;
      }
      // No heuristic based on similar UUID prefixes or guessed names.
      // Keep readable text, but do not link it to another person's card.
      return label;
    },
  );
}

/** Only constructed evidence records from the typed read tools enter this path. */
export function collectEventEvidenceReferences(
  value: unknown,
  people: ReadonlyMap<string, string>,
  sources: Map<string, Extract<AnswerReference, { kind: "source" }>>,
) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const row = value as Record<string, unknown>;
  const accept = (raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const evidence = raw as { person?: { id?: string }; event?: { label?: string; href?: string }; sources?: Array<{ title?: string; reference?: string; href?: string }> };
    const id = evidence.person?.id;
    if (!id || !people.has(id)) return;
    const prefix = archiveTargetPath({ kind: "person", id });
    const add = (label: string | undefined, href: string | undefined, reference?: string) => {
      if (!label || !href?.startsWith(prefix + "#")) return;
      if (!/^#drevo-(?:birth|death|event|source|union)-[a-f0-9]{2,16}$/.test(href.slice(prefix.length))) return;
      sources.set(href, { kind: "source", personId: id, label, url: href, ...(reference ? { reference } : {}) });
    };
    add(evidence.event?.label, evidence.event?.href);
    for (const source of evidence.sources || []) add(source.title, source.href, source.reference);
  };
  if (Array.isArray(row.evidence)) row.evidence.forEach(accept);
  else accept(row.evidence);
  for (const key of ["events", "places", "people"])
    if (Array.isArray(row[key])) for (const item of row[key]) collectEventEvidenceReferences(item, people, sources);
}

export function collectSourceReferences(
  value: unknown,
  personId: string,
  sources: Map<string, Extract<AnswerReference, { kind: "source" }>>,
) {
  if (Array.isArray(value)) {
    for (const item of value) collectSourceReferences(item, personId, sources);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>,
    label =
      typeof record.title === "string" && record.title.trim()
        ? record.title.trim()
        : "",
    reference =
      typeof record.reference === "string" && record.reference.trim()
        ? record.reference.trim()
        : undefined,
    rawUrl =
      typeof record.url === "string" && record.url.trim()
        ? record.url.trim()
        : undefined,
    url = rawUrl && /^https?:\/\/[^\s]+$/i.test(rawUrl) ? rawUrl : undefined;
  if (label && (reference || url)) {
    const key = `${personId}\0${label}\0${reference || ""}\0${url || ""}`;
    sources.set(key, {
      kind: "source",
      personId,
      label,
      ...(reference ? { reference } : {}),
      ...(url ? { url } : {}),
    });
  }
  for (const item of Object.values(record))
    collectSourceReferences(item, personId, sources);
}
