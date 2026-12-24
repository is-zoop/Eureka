"use client";

import { useMemo, useState, type ReactNode } from "react";
import { LibraryIcon } from "lucide-react";
import { LabelTooltip } from "@/components/ui/tooltip";
import { MarkdownCitations } from "@/components/content/MarkdownBody";
import { DocumentPreviewSheet } from "@/features/knowledge/ui/DocumentPreviewSheet";
import { knowledgeCitations } from "@/features/subagents/shared/knowledge-citations";
import { useI18n } from "@/hooks/useI18n";
import type { AgentMessage } from "@/lib/types";

export function KnowledgeCitations({ messages, start, end, children }: {
  messages: readonly AgentMessage[]; start: number; end: number; children: ReactNode;
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<string>();
  const documents = useMemo(() => knowledgeCitations(messages, start, end), [messages, start, end]);
  const links = useMemo(() => {
    const buttons = new Map<string, ReactNode>();
    for (const [name, document] of documents) {
      if (!document) continue;
      const label = t("kb.previewCitation", { name });
      buttons.set(name, <LabelTooltip content={label}>
        <button type="button" aria-label={label} aria-haspopup="dialog"
          className="markdown-file-link"
          onClick={() => setSelected(name)}>
          <span aria-hidden="true" className="markdown-file-link-icon">
            <LibraryIcon size="1.05em" strokeWidth={1.75} />
          </span>
          {"\u2060"}
          <span className="markdown-file-link-label">{name}</span>
        </button>
      </LabelTooltip>);
    }
    return buttons.size ? buttons : null;
  }, [documents, t]);
  const document = selected && documents.get(selected);
  return <>
    <MarkdownCitations.Provider value={links}>{children}</MarkdownCitations.Provider>
    {document && <DocumentPreviewSheet open busy={false} blockImages title={document.name}
      status="citation" statusLabel={t("kb.citation")} revision={document.version}
      baseName={document.library + " · " + t("kb.citationRevision", { revision: document.revision })}
      passages={document.passages.map(({ startLine, endLine, text }) => ({
        label: t("kb.citationLines", { start: startLine, end: endLine }), text,
      }))}
      onClose={() => setSelected(undefined)} />}
  </>;
}
