import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { advanceStreamReveal, rehypeStreamReveal, streamRevealParts, ChatTextReveals, assistantRevealKey } = await jiti.import("../../features/chat/shared/stream-reveal.ts");
const { markdownRehypePlugins, markdownRemarkPlugins } = await jiti.import("../../components/content/markdown.ts");

function reveal(source, previous = "") {
  return advanceStreamReveal(advanceStreamReveal(null, previous, true, 1000), source, true, 1010);
}
function render(state, revealStructured = false) {
  return renderToStaticMarkup(React.createElement(ReactMarkdown, {
    remarkPlugins: markdownRemarkPlugins,
    rehypePlugins: [...markdownRehypePlugins, [rehypeStreamReveal, state, revealStructured]],
  }, state.source));
}

test("history and recovered snapshots are static and the final tail keeps its animation clock", () => {
  const initial = advanceStreamReveal(null, "Already loaded", true, 1000);
  assert.equal(initial.batches.length, 0);
  const added = advanceStreamReveal(initial, "Already loaded!", true, 1010);
  assert.equal(added.batches.length, 1);
  assert.equal(advanceStreamReveal(added, "Replaced", true, 1020).batches.length, 0);
  const finished = advanceStreamReveal(added, "Already loaded! Last batch arrives on completion.", false, 1020);
  assert.deepEqual(finished.batches[0], added.batches[0]);
  assert.equal(finished.batches.at(-1).end, finished.source.length);
  assert.equal(advanceStreamReveal(finished, finished.source, false, 1400).batches.length, 0);
  assert.doesNotMatch(render(initial), /data-stream/);
});

test("burst output catches up with bounded animated DOM and delay", () => {
  const state = reveal("字".repeat(10000));
  assert.equal(state.batches.length, 8);
  assert.equal(state.batches[0].delay, 0);
  assert.equal(state.batches[0].start, 0);
  assert.equal(state.batches.at(-1).delay, 112);
  assert.equal(state.batches.at(-1).end, state.source.length);
  assert.equal(streamRevealParts(state).map(({ text }) => text).join(""), state.source);
  assert.equal((render(state).match(/data-stream-born-at/g) ?? []).length, 8);
});

test("new batches preserve animation clocks and drop expired ranges", () => {
  const first = reveal("abc");
  const next = advanceStreamReveal(first, "abcd", true, 1050);
  assert.deepEqual(next.batches.slice(0, 1), first.batches);
  const late = advanceStreamReveal(next, "abcde", true, 1500);
  assert.equal(late.batches.length, 1);
  assert.equal(late.batches[0].start, 4);
});

test("Chinese, combining marks and joined emoji remain whole graphemes", () => {
  const text = "中e\u0301👨‍👩‍👧‍👦👍🏽";
  const state = reveal(text);
  const parts = streamRevealParts(state);
  assert.equal(parts.map(({ text }) => text).join(""), text);
  for (const grapheme of ["e\u0301", "👨‍👩‍👧‍👦", "👍🏽"]) assert.ok(parts.some(({ text }) => text.includes(grapheme)));
});

test("Markdown formatting and link destinations stay intact while new labels animate", () => {
  const state = reveal("Existing **bold** [new](https://example.com)", "Existing **bold** ");
  const html = render(state);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /href="https:\/\/example.com"/);
  assert.match(html, /<a[^>]*><span data-stream/);
  assert.equal(html.replace(/<[^>]+>/g, ""), "Existing bold new");
});

test("code, tables, Mermaid, formulas, escapes and entities remain untouched", () => {
  for (const markdown of ["`code`", "```js\nconst x = 1;\n```", "```mermaid\ngraph TD; A-->B;\n```", "| A | B |\n| - | - |\n| C | D |", "$x + y$", "a &amp; b", String.raw`escaped \* text`]) {
    const html = render(reveal(markdown));
    assert.doesNotMatch(html, /data-stream/, markdown);
  }
});

test("recording tables use staggered row timings without splitting cell text or Markdown links", () => {
  const markdown = String.raw`录制完成。

| 请求 | 状态 |
| --- | --- |
| [示例](https://example.test/) | 200 |
| second\_request | 204 |`;
  const markup = render(advanceStreamReveal(null, markdown, false, 1000, true), true);
  const starts = [...markup.matchAll(/<tr [^>]*data-stream-delay="([^"]+)"/g)].map((row) => Number(row[1]));
  assert.equal(starts.length, 3);
  assert.ok(starts[0] < starts[1] && starts[1] < starts[2]);
  assert.ok(starts.at(-1) <= 112);
  assert.match(markup, /<td><a href="https:\/\/example\.test\/">示例<\/a><\/td>/);
  assert.match(markup, /<td>second_request<\/td>/);
});

test("animations do not split an existing emoji when a later delta adds a joiner", () => {
  const state = reveal("👨‍👩", "👨");
  assert.doesNotMatch(render(state), /data-stream/);
});

test("fresh completed text starts with a small batch while cached history is immediately readable", () => {
  const text = "网页回放结束。".repeat(15);
  const fresh = advanceStreamReveal(null, text, false, 1000, true);
  assert.equal(fresh.batches[0].start, 0);
  assert.ok(fresh.batches[0].end < text.length / 2);
  assert.equal(fresh.batches.at(-1).end, text.length);
  assert.equal(advanceStreamReveal(null, text, false, 1400).batches.length, 0);
});

test("a subagent reply delivered in one burst is paced without replaying history", () => {
  const text = "已核对当前对话可用的连接器。".repeat(12);
  const first = advanceStreamReveal(null, text, false, 1000, true, true);
  assert.ok(first.batches.length > 8);
  assert.ok(first.batches.at(-1).delay >= 600);
  assert.ok(first.batches.at(-1).delay <= 840);
  const completed = advanceStreamReveal(first, first.source, false, 1030, true, true);
  assert.deepEqual(completed.batches, first.batches);
  assert.equal(streamRevealParts(completed).map(({ text }) => text).join(""), text);
  assert.equal(advanceStreamReveal(null, text, false, 1030, false, true).batches.length, 0);
});

test("subagent tables reveal complete rows with the same pacing as their surrounding text", () => {
  const markdown = ["已查到。", "", "| 市场 | 连接器 |", "| --- | --- |", ...Array.from({ length: 6 }, (_, i) => `| 可用 | 工具 ${i} |`)].join("\n");
  const markup = render(advanceStreamReveal(null, markdown, true, 1000, true, true), true);
  const starts = [...markup.matchAll(/<tr [^>]*data-stream-delay="([^"]+)"/g)].map((row) => Number(row[1]));
  assert.equal(starts.length, 7);
  assert.ok(starts.every((delay, i) => i === 0 || delay > starts[i - 1]));
  assert.ok(starts.at(-1) > 112);
  assert.match(markup, /<td>工具 5<\/td>/);
});

test("live and completed block views share a cache even when the provider changes the timestamp", () => {
  const reveals = new ChatTextReveals();
  const start = assistantRevealKey(10);
  const completion = assistantRevealKey(20);
  reveals.observe(start);
  reveals.get(start).parts.set(3, reveal("partial"));
  reveals.alias(start, completion);
  const final = advanceStreamReveal(reveals.get(completion).parts.get(3), "partial tail", false, 1020);
  assert.equal(final.batches[0].start, 0);
  assert.equal(final.batches.find(({ bornAt }) => bornAt === 1020).start, 7);
  assert.equal(final.batches.at(-1).end, final.source.length);
});
