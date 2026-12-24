"use client";

import { useMemo } from "react";
import ReactMarkdown from "react-markdown";
import {
  markdownPreviewRehypePlugins,
  markdownPreviewRemarkPlugins,
  normalizeDisplayMath,
} from "@/components/content/markdown";
import { CodeBlock, MermaidBlock } from "@/components/content/MermaidBlock";
import { parseFrontmatter } from "@/features/files/shared/frontmatter";
import { FrontmatterCard } from "@/features/files/ui/FrontmatterCard";

function safeHref(href?: string): string | undefined {
  if (!href) return undefined;
  if (href.startsWith("#")) return href;
  try {
    const parsed = new URL(href);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function safeImageSrc(src?: string): string | undefined {
  if (!src) return undefined;
  try {
    const parsed = new URL(src);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return src;
  } catch {
    return undefined;
  }
  return undefined;
}

export function KnowledgePreview({
  content,
  raw,
  blockImages = true,
}: {
  content?: string;
  raw: boolean;
  blockImages?: boolean;
}) {
  const parsed = useMemo(() => {
    if (!content || raw) return { frontmatter: null, body: "" };
    const fm = parseFrontmatter(content);
    const body = normalizeDisplayMath(fm.rest);
    return { frontmatter: fm.data, body };
  }, [content, raw]);

  if (raw) {
    return (
      <pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border)] bg-[var(--bg-subtle)] p-4 font-mono text-xs leading-6 text-[var(--text)]">
        {content}
      </pre>
    );
  }

  return (
    <article className="markdown-body rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] px-5 py-4 text-left text-[var(--text)]">
      {parsed.frontmatter && <FrontmatterCard data={parsed.frontmatter} />}
      <ReactMarkdown
        remarkPlugins={markdownPreviewRemarkPlugins}
        rehypePlugins={markdownPreviewRehypePlugins}
        disallowedElements={blockImages ? ["img"] : undefined}
        components={{
          code({ className, children, ...props }) {
            delete props.node;
            const lang = className?.replace("language-", "").toLowerCase() ?? "";
            const text = String(children);
            const isBlock = Boolean(className?.includes("language-")) || text.includes("\n");
            if (isBlock) {
              if (lang === "mermaid") {
                return <MermaidBlock code={text.replace(/\n$/, "")} defaultPreview />;
              }
              return <CodeBlock code={text.replace(/\n$/, "")} lang={lang} />;
            }
            return (
              <code className="markdown-inline-code" {...props}>
                {children}
              </code>
            );
          },
          pre({ children }) {
            return <>{children}</>;
          },
          table({ children }) {
            return (
              <div className="markdown-table-wrap">
                <table className="markdown-table">{children}</table>
              </div>
            );
          },
          a({ children, href }) {
            const safe = safeHref(href);
            if (!safe) return <span className="font-medium underline">{children}</span>;
            if (safe.startsWith("#")) return <a href={safe}>{children}</a>;
            return (
              <a href={safe} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          img({ src, alt, ...props }) {
            delete props.node;
            const safe = typeof src === "string" ? safeImageSrc(src) : undefined;
            if (!safe || blockImages) {
              return alt ? <span className="text-xs text-[var(--text-muted)]">[{alt}]</span> : null;
            }
            // eslint-disable-next-line @next/next/no-img-element
            return <img src={safe} alt={alt ?? ""} loading="lazy" className="my-3 max-w-full rounded-lg border border-[var(--border)]" {...props} />;
          },
          input({ type, checked }) {
            return type === "checkbox" ? (
              <input
                type="checkbox"
                checked={Boolean(checked)}
                readOnly
                className="mr-1.5 size-3.5 align-middle accent-[var(--accent)]"
              />
            ) : null;
          },
        }}
      >
        {parsed.body}
      </ReactMarkdown>
    </article>
  );
}
