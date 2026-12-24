import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeCitations } from "../../features/subagents/shared/knowledge-citations.ts";

const toolName = "eureka_subagent_knowledge";
const call = { role: "assistant", content: [{ type: "toolCall", toolCallId: "lookup", toolName }] };
const hit = { source: "haze", libraryId: 1, library: "开发文档", documentId: 2, name: "quick-start.md",
  version: 1, revision: 2, startLine: 35, endLine: 62, text: "步骤", reference: "private" };
function result(...excerpts) {
  return { role: "toolResult", toolCallId: "lookup", content: [{ type: "text", text: JSON.stringify({ excerpts }) }] };
}

test("only same-turn knowledge excerpts are grouped in line order without lookup tokens", () => {
  const messages = [call, result({ ...hit, text: "old" }), call, result(hit, hit,
    { ...hit, startLine: 1, endLine: 3, text: "简介" }), result({ ...hit, text: "later" })];
  assert.deepEqual(knowledgeCitations(messages, 2, 4).get(hit.name), {
    library: hit.library, name: hit.name, version: 1, revision: 2,
    passages: [{ startLine: 1, endLine: 3, text: "简介" }, { startLine: 35, endLine: 62, text: "步骤" }],
  });
});

test("unmatched, failed, unrelated or invalid results cannot provide previews", () => {
  const messages = [result(hit), call, { ...result(hit), toolName: "read" }, { ...result(hit), isError: true },
    { ...result(hit), toolCallId: "other" }, { ...result(hit), content: [{ type: "text", text: "{" }] },
    result(null, { ...hit, endLine: 1 }, { ...hit, source: "local" })];
  assert.equal(knowledgeCitations(messages, 0, messages.length).size, 0);
});

test("ambiguous names across libraries or revisions do not open the wrong document", () => {
  for (const change of [{ libraryId: 2 }, { revision: 3 }, { documentId: 3 }]) {
    assert.equal(knowledgeCitations([call, result(hit, { ...hit, ...change })], 0, 2).get(hit.name), null);
  }
});

test("KnowledgeCitations renders pill chips matching URL and file link styling", async () => {
  const React = (await import("react")).default;
  globalThis.React = React;
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createJiti } = await import("jiti");
  const jiti = createJiti(import.meta.url, { jsx: true, alias: { "@": process.cwd() } });
  const { I18nProvider } = await jiti.import("@/hooks/useI18n");
  const { MarkdownBody } = await jiti.import("@/components/content/MarkdownBody");
  const { KnowledgeCitations } = await jiti.import("@/features/chat/ui/KnowledgeCitations");

  const html = renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        KnowledgeCitations,
        { messages: [call, result(hit)], start: 0, end: 2 },
        React.createElement(MarkdownBody, null, "来源：开发文档，《quick-start.md》（版本 1）。"),
      ),
    ),
  );
  assert.match(html, /class="markdown-file-link"/);
  assert.match(html, /class="markdown-file-link-icon"/);
  assert.match(html, /class="markdown-file-link-label">quick-start\.md<\/span>/);
  assert.doesNotMatch(html, /decoration-dotted|markdown-citation-chip|《quick-start\.md》/);
});
