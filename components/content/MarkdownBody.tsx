"use client";

import { createContext, isValidElement, memo, useContext, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform, type Components, type Options } from "react-markdown";
import type { Root, RootContent } from "hast";
import { resolveLocalFileHref } from "@/features/files/shared/file-links";
import { encodeFilePathForApi, getFileName } from "@/features/files/shared/file-paths";
import { markdownRehypePlugins, markdownRemarkPlugins, markdownSafeRehypePlugins, normalizeDisplayMath, remarkDeferIncompleteTable } from "@/components/content/markdown";
import { MermaidBlock, CodeBlock } from "./MermaidBlock";
import { rehypeStreamReveal, streamRevealParts } from "@/features/chat/shared/stream-reveal";
import { useTextReveal } from "@/features/chat/client/useTextReveal";
import { saveFileAs } from "@/features/files/shared/save-file";
import { notify } from "@/features/workspace/shared/notification-store";
import { FileContextMenu } from "@/features/files/ui/FileContextMenu";
import { FolderIcon, getFileIcon } from "@/features/files/ui/FileIcons";
import { InlineUrlChip } from "./InlineUrlChip";
import { isBareHttpUrlLink } from "./url-chip";

interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  cwd?: string;
  sessionId?: string;
  onOpenFile?: (filePath: string) => void;
  remote?: boolean;
  revealKey?: string;
  revealPart?: number;
  revealStructured?: boolean;
  deferIncompleteTable?: boolean;
  pacedReveal?: boolean;
}

const InsideMarkdownLink = createContext(false);
export const MarkdownCitations = createContext<ReadonlyMap<string, ReactNode> | null>(null);

function markCitations(citations: ReadonlyMap<string, ReactNode>) {
  return (tree: Root) => {
    function visit(parent: Root | Extract<RootContent, { type: "element" }>) {
      if (parent.type === "element" && ["a", "code", "pre", "math", "button"].includes(parent.tagName)) return;
      parent.children = parent.children.flatMap((node): RootContent[] => {
        if (node.type === "element") visit(node);
        if (node.type !== "text" || !node.value.includes("《")) return [node];
        const parts: RootContent[] = [];
        let offset = 0;
        for (const match of node.value.matchAll(/《([^《》\n]+)》/gu)) {
          if (!citations.has(match[1])) continue;
          if (match.index > offset) parts.push({ type: "text", value: node.value.slice(offset, match.index) });
          parts.push({ type: "element", tagName: "span", properties: { dataCitation: match[1] },
            children: [{ type: "text", value: match[0] }] });
          offset = match.index + match[0].length;
        }
        if (!offset) return [node];
        if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
        return parts;
      }) as typeof parent.children;
    }
    visit(tree);
  };
}
const LOCAL_FILE_MARKER = "#eureka-local-file=";
const INLINE_FILE_EXTENSIONS =
  "cjs|cpp|css|csv|docx?|gif|hpp|html?|java|jpe?g|jsonl?|jsx?|kt|md|mjs|pdf|png|pptx?|py|rs|scss|sh|sql|svelte|svg|swift|toml|tsv|tsx?|txt|vue|webp|xlsx?|xml|ya?ml|zip";
const INLINE_FILE_NAME_RE = new RegExp(`^[\\w-][\\w .-]*\\.(?:${INLINE_FILE_EXTENSIONS})(?::\\d+(?::\\d+)?)?$`, "i");
const FILE_LINK_ICON_SIZE = "1.05em";
const streamingTableRemarkPlugins: Options["remarkPlugins"] = [
  ...(markdownRemarkPlugins ?? []), remarkDeferIncompleteTable,
];

function preserveLocalFileLinks(cwd?: string) {
  return (tree: Root) => {
    const visit = (node: Root | RootContent) => {
      if (node.type === "element" && node.tagName === "a") {
        const href = node.properties.href;
        if (typeof href === "string" && !defaultUrlTransform(href)) {
          const path = resolveLocalFileHref(href, cwd);
          if (path) node.properties.href = `${LOCAL_FILE_MARKER}${encodeURIComponent(path)}`;
        }
      }
      if ("children" in node) node.children.forEach(visit);
    };
    visit(tree);
  };
}

function hasImageDescendant(node: RootContent | undefined): boolean {
  if (!node || node.type !== "element") return false;
  if (node.tagName === "img" || node.tagName === "picture") return true;
  return node.children.some(hasImageDescendant);
}

function isDirectoryHref(href: string | undefined, markedPath: string | undefined): boolean {
  const raw = markedPath ? (() => {
    try {
      return decodeURIComponent(markedPath);
    } catch {
      return markedPath;
    }
  })() : (href ?? "");
  const clean = raw.split("#", 1)[0].split("?", 1)[0].trim();
  return /[\\/]$/.test(clean);
}

function renderFileLinkContent(icon: ReactNode, label: ReactNode): ReactNode {
  return (
    <>
      <span aria-hidden="true" className="markdown-file-link-icon">{icon}</span>
      {"\u2060"}
      <span className="markdown-file-link-label">{label}</span>
    </>
  );
}

function InlineFilePath({ path, sessionId, onOpen, children }: { path: string; sessionId?: string; onOpen: () => void; children: ReactNode }) {
  if (useContext(InsideMarkdownLink)) return children;
  return (
    <FileContextMenu target={{ path, sessionId }} tooltip={path} onPreview={onOpen}>
      <button type="button" className="markdown-file-link" onClick={onOpen}>
        {renderFileLinkContent(getFileIcon(getFileName(path), FILE_LINK_ICON_SIZE), children)}
      </button>
    </FileContextMenu>
  );
}

function StreamTextBatch({ children, bornAt, delay, as: Tag = "span" }: { children: ReactNode; bornAt: number; delay: number; as?: "span" | "tr" }) {
  // Keep an existing animation's clock stable; remounts catch up instead of replaying.
  const [initialDelay] = useState(() => delay - Math.max(0, Date.now() - bornAt));
  return <Tag className="stream-reveal-batch" style={{ animationDelay: `${initialDelay}ms` }}>{children}</Tag>;
}

function extractPlainLinkText(node: ReactNode): string | null {
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) {
    let text = "";
    for (const child of node) {
      const part = extractPlainLinkText(child);
      if (part === null) return null;
      text += part;
    }
    return text;
  }
  if (isValidElement<{ children?: ReactNode }>(node) && node.type === StreamTextBatch) {
    return extractPlainLinkText(node.props.children);
  }
  return null;
}

export function RevealedPlainText({ children, revealKey }: { children: string; revealKey?: string }) {
  const reveal = useTextReveal(children, false, revealKey);
  if (!reveal.batches.length) return children;
  return streamRevealParts(reveal).map(({ text, offset, batch }) => batch
    ? <StreamTextBatch key={`${batch.bornAt}:${offset}`} bornAt={batch.bornAt} delay={batch.delay}>{text}</StreamTextBatch>
    : text);
}

export const MarkdownBody = memo(function MarkdownBody({ children, className, isStreaming, cwd, sessionId, onOpenFile, remote = false, revealKey, revealPart, revealStructured = false, deferIncompleteTable = false, pacedReveal = false }: MarkdownBodyProps) {
  const normalizedMarkdown = useMemo(() => normalizeDisplayMath(children), [children]);
  const citations = useContext(MarkdownCitations);
  const reveal = useTextReveal(normalizedMarkdown, Boolean(isStreaming), revealKey, revealPart, pacedReveal);
  const rehypePlugins = useMemo<NonNullable<Options["rehypePlugins"]>>(() => {
    const plugins = remote ? markdownSafeRehypePlugins : markdownRehypePlugins ?? [];
    const withLocalFiles: NonNullable<Options["rehypePlugins"]> = !remote && onOpenFile
      ? [...plugins.slice(0, 1), [preserveLocalFileLinks, cwd], ...plugins.slice(1)] : plugins;
    const linked: NonNullable<Options["rehypePlugins"]> = citations?.size
      ? [...withLocalFiles, [markCitations, citations]] : withLocalFiles;
    return reveal.batches.length ? [...linked, [rehypeStreamReveal, reveal, revealStructured || pacedReveal]] : linked;
  }, [cwd, onOpenFile, remote, reveal, revealStructured, pacedReveal, citations]);
  // Stable renderer identities keep stateful blocks mounted across message hover updates.
  const components = useMemo<Components>(() => ({
    span({ node, children, ...props }) {
      const title = node?.properties.dataCitation;
      if (typeof title === "string" && citations?.has(title)) return citations.get(title);
      const bornAt = node?.properties.dataStreamBornAt;
      const delay = node?.properties.dataStreamDelay;
      if (typeof bornAt === "number" && typeof delay === "number") {
        return <StreamTextBatch key={`${bornAt}:${node?.properties.dataStreamOffset}`} bornAt={bornAt} delay={delay}>{children}</StreamTextBatch>;
      }
      return <span {...props}>{children}</span>;
    },
    code({ className, children, ...props }) {
      // Parser metadata belongs to the renderer, not to the DOM element.
      delete props.node;
      const lang = className?.replace("language-", "").toLowerCase() ?? "";
      const raw = String(children);
      const isBlock = className?.includes("language-") || raw.includes("\n");
      if (isBlock) {
        if (lang === "mermaid" && !remote) {
          return <MermaidBlock code={raw.replace(/\n$/, "")} isStreaming={isStreaming} />;
        }
        return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} isStreaming={isStreaming} />;
      }
      const code = (
        <code
          className="markdown-inline-code"
          {...props}
        >
          {children}
        </code>
      );
      const hasDirectory = /^(?:[a-z]:[\\/]|[/\\]|[^\s/\\]+[/\\])/i.test(raw) && /\.[\w-]+(?::\d+(?::\d+)?)?$/.test(raw);
      const hasFileName = INLINE_FILE_NAME_RE.test(raw);
      const path = !remote && onOpenFile && (hasDirectory || hasFileName) ? resolveLocalFileHref(raw, cwd) : null;
      return path && onOpenFile ? <InlineFilePath path={path} sessionId={sessionId} onOpen={() => onOpenFile(path)}>{code}</InlineFilePath> : code;
    },
    pre({ children }) {
      return <>{children}</>;
    },
    a({ node, href, children, ...props }) {
      const hasImage = hasImageDescendant(node);
      const plainText = extractPlainLinkText(children);
      const isBareUrl = isBareHttpUrlLink(href, plainText);
      if (remote) {
        if (isBareUrl && href) return <InlineUrlChip href={href} />;
        return href && /^https?:\/\//i.test(href)
          ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          : <>{children}</>;
      }
      const label = <InsideMarkdownLink.Provider value>{children}</InsideMarkdownLink.Provider>;
      if (href && /^\/api\/automation\/apps\/[a-f0-9-]{36}\/runtime\?/.test(href)) {
        const artifactHref = href;
        const query = new URLSearchParams(href.split("?", 2)[1]);
        if (query.get("mode") === "artifact") {
          const name = query.get("filename") ?? "artifact";
          const artifactClassName = hasImage
            ? props.className
            : ["markdown-file-link", props.className].filter(Boolean).join(" ");
          return <a href={href} {...props} className={artifactClassName} onClick={event => {
            event.preventDefault();
            void saveFileAs(name, async () => {
              const response = await fetch(artifactHref, { cache: "no-store", signal: AbortSignal.timeout(30000) });
              if (!response.ok) { const data = await response.json(); throw new Error(data.error ?? "下载未完成。"); }
              return response.blob();
            }).catch(cause => notify({ id: `automation-download:${href}`, type: "error", message: cause instanceof Error ? cause.message : "下载未完成。" }));
          }}>{hasImage ? label : renderFileLinkContent(getFileIcon(name, FILE_LINK_ICON_SIZE), label)}</a>;
        }
      }
      const markedPath = href?.startsWith(LOCAL_FILE_MARKER) ? href.slice(LOCAL_FILE_MARKER.length) : undefined;
      const filePath = onOpenFile ? resolveLocalFileHref(markedPath ?? href, cwd) : null;
      const openFile = onOpenFile;
      if (!filePath || !openFile) {
        if (isBareUrl && href) return <InlineUrlChip href={href} />;
        return (
          <a href={href} {...props} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        );
      }

      const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const target = event.currentTarget.getAttribute("target");
        if (target && target !== "_self") return;
        event.preventDefault();
        openFile(filePath);
      };
      const fileQuery = new URLSearchParams({ type: "download" });
      if (sessionId) fileQuery.set("sessionId", sessionId);
      const safeHref = markedPath ? `/api/files/${encodeFilePathForApi(filePath)}?${fileQuery}` : href;
      const fileLinkClassName = hasImage
        ? props.className
        : ["markdown-file-link", props.className].filter(Boolean).join(" ");
      const icon = isDirectoryHref(href, markedPath)
        ? <FolderIcon size={FILE_LINK_ICON_SIZE} />
        : getFileIcon(getFileName(filePath), FILE_LINK_ICON_SIZE);

      const { title: linkTitle, ...anchorProps } = props;
      return (
        <FileContextMenu target={{ path: filePath, sessionId }} tooltip={linkTitle ?? filePath} onPreview={() => openFile(filePath)}>
          <a
            href={safeHref}
            {...anchorProps}
            className={fileLinkClassName}
            onClick={handleClick}
          >
            {hasImage ? label : renderFileLinkContent(icon, label)}
          </a>
        </FileContextMenu>
      );
    },
    img({ src, alt, ...props }) {
      if (remote) return alt ? <span>{alt}</span> : null;
      delete props.node;
      const filePath = typeof src === "string" ? resolveLocalFileHref(src, cwd) : null;
      const imageSrc = filePath
        ? `/api/files/${encodeFilePathForApi(filePath)}?type=read`
        : src;
      // Dynamic local paths are served directly by the file API.
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
    },
    table({ children }) {
      return (
        <div className="markdown-table-wrap">
          <table className="markdown-table">{children}</table>
        </div>
      );
    },
    tr({ node, children, ...props }) {
      const bornAt = node?.properties.dataStreamBornAt;
      const delay = node?.properties.dataStreamDelay;
      if (typeof bornAt === "number" && typeof delay === "number") {
        return <StreamTextBatch as="tr" key={`${bornAt}:${node?.properties.dataStreamOffset}`} bornAt={bornAt} delay={delay}>{children}</StreamTextBatch>;
      }
      return <tr {...props}>{children}</tr>;
    },
  }), [cwd, isStreaming, onOpenFile, remote, sessionId, citations]);

  return (
    <div className={["markdown-body", className].filter(Boolean).join(" ")} data-streaming={Boolean(isStreaming)}>
      <ReactMarkdown
        skipHtml={remote}
        remarkPlugins={isStreaming && deferIncompleteTable ? streamingTableRemarkPlugins : markdownRemarkPlugins}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {normalizedMarkdown}
      </ReactMarkdown>
    </div>
  );
});
