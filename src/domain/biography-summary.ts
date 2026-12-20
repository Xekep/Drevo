import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Nodes } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);

/** Pasted Markdown can escape the colon in [^1]: and use a backslash on blank lines. */
export function biographyMarkdown(source: string): string {
  const escapedNote = /^( {0,3}\[\^[^\]\s]+\])\\:/m;
  if (!escapedNote.test(source)) return source;
  const lines = source.split(/\r\n?|\n/);
  // Limit repairs to prose. In particular, leave fenced code and GeoJSON untouched.
  for (const block of parser.parse(source).children) {
    if (block.type !== "paragraph" || !block.position) continue;
    for (let i = block.position.start.line - 1; i < block.position.end.line; i++) {
      if (escapedNote.test(lines[i])) {
        lines[i] = lines[i].replace(escapedNote, "$1:").replace(/(?<!\\)\\$/, "");
      } else if (lines[i] === "\\") {
        lines[i] = "";
        if (i > 0) lines[i - 1] = lines[i - 1].replace(/(?<!\\)\\$/, "");
      }
    }
  }
  return lines.join("\n");
}

/** Preview prose only: embedded GeoJSON, URLs and Markdown syntax are not an excerpt. */
export function biographySummary(source: string): string | null {
  if (source.length <= 600) return null;
  const prose = (node: Nodes): string => {
    if (node.type === "text" || node.type === "inlineCode") return node.value;
    if (node.type === "code" || node.type === "html" || node.type === "definition" ||
      node.type === "footnoteDefinition") return "";
    if (node.type === "break") return " ";
    if (!("children" in node)) return "";
    return node.children.map(prose).join(["root", "list", "listItem", "blockquote", "table", "tableRow"].includes(node.type) ? " " : "");
  };
  const text = prose(parser.parse(source)).replace(/\s+/g, " ").trim();
  const characters = Array.from(text);
  if (characters.length <= 600) return null;
  const prefix = characters.slice(0, 280).join("");
  const boundary = prefix.lastIndexOf(" ");
  return `${boundary > 200 ? prefix.slice(0, boundary) : prefix}…`;
}
