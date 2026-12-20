import { externalLinkAttributes } from "../shared/external-links.ts";
import { createContext, memo, useContext, useId, type MouseEvent } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { BiographyMapPreview } from "./biography-map-preview";

const OpenMap = createContext<((source: string) => void) | undefined>(undefined);

function followFootnote(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  const link = event.currentTarget;
  // GFM uses the same encoded identifier in the fragment and the element id.
  const target = link.ownerDocument.getElementById(link.hash.slice(1));
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

// Stable component types keep embedded maps mounted when Markdown re-renders.
const components: Components = {
  pre: function MarkdownBlock({ node, children }) {
    const onOpenMap = useContext(OpenMap);
    const code = node?.children[0];
    if (onOpenMap && code?.type === "element" && code.tagName === "code" &&
      Array.isArray(code.properties.className) && code.properties.className.includes("language-geojson")) {
      const source = code.children.map(child => child.type === "text" ? child.value : "").join("").trimEnd();
      return <BiographyMapPreview source={source} onOpen={onOpenMap} />;
    }
    return <pre>{children}</pre>;
  },
  // Give references their own accessible names instead of GFM's global footnote-label id.
  h2: ({ children }) => <h2>{children}</h2>,
  li: ({ children, id, className }) => (
    <li id={id} className={className} tabIndex={id ? -1 : undefined}>{children}</li>
  ),
  a: ({ node, children, href, id, "aria-label": label }) => {
    if (!href) return <>{children}</>;
    const reference = node?.properties.dataFootnoteRef !== undefined;
    if (reference || node?.properties.dataFootnoteBackref !== undefined) {
      return (
        <a href={href} id={id} onClick={followFootnote}
          className={reference ? "footnote-ref" : "footnote-return"}
          aria-label={reference ? `Сноска ${children}` : label}>
          {children}
        </a>
      );
    }
    return <a href={href} target="_blank" rel="noopener noreferrer" {...externalLinkAttributes(href)}>{children}</a>;
  },
};
const remarkPlugins = [remarkGfm];

export const MarkdownText = memo(function MarkdownText({
  text,
  className,
  onOpenMap,
}: {
  text: string;
  className: string;
  onOpenMap?: (source: string) => void;
}) {
  const scope = useId();
  return (
    <div className={className}>
      <OpenMap value={onOpenMap}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        remarkRehypeOptions={{
          clobberPrefix: `user-content-${scope}-`,
          footnoteLabel: "Примечания",
          footnoteBackLabel: (index, occurrence) =>
            `Вернуться к сноске ${index + 1}` + (occurrence > 1 ? `, упоминание ${occurrence}` : ""),
        }}
        skipHtml
        components={components}
      >
        {text}
      </ReactMarkdown>
      </OpenMap>
    </div>
  );
});
