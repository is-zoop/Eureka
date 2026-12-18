import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { MarkdownBody } = await jiti.import("../../components/content/MarkdownBody.tsx");
const { ChatTextRevealVisibilityContext } = await jiti.import("@/features/chat/client/useTextReveal");
const { normalizeDisplayMath } = await jiti.import("../../components/content/markdown.ts");

function renderMarkdown(markdown) {
  return renderToStaticMarkup(
    React.createElement(MarkdownBody, {
      cwd: "/home/me/project",
      onOpenFile() {},
    }, markdown),
  );
}

test("marks streaming separately so pretty wrapping only applies to completed prose", () => {
  for (const isStreaming of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(MarkdownBody, { isStreaming }, "A paragraph with `code`."));
    assert.match(html, new RegExp(`data-streaming="${isStreaming}"`));
    assert.match(html, /<code class="markdown-inline-code">code<\/code>/);
  }
});

test("a subagent live reply paces its first populated snapshot", () => {
  const text = "正在核对当前会话可以使用的连接器。".repeat(8);
  const render = isStreaming => renderToStaticMarkup(
    React.createElement(MarkdownBody, { pacedReveal: true, isStreaming }, text),
  );
  assert.ok((render(true).match(/class="stream-reveal-batch"/g) ?? []).length > 8);
  assert.doesNotMatch(render(false), /stream-reveal-batch/);
});

test("text in a hidden chat is already shown when the live snapshot is rendered", () => {
  const text = "已经收到的回复内容。".repeat(8);
  const html = renderToStaticMarkup(React.createElement(ChatTextRevealVisibilityContext.Provider, { value: false },
    React.createElement(MarkdownBody, { isStreaming: true, pacedReveal: true }, text),
  ));
  assert.ok(html.includes(text));
  assert.doesNotMatch(html, /stream-reveal-batch/);
});

test("subagent streaming hides a trailing Markdown table opener until the delimiter arrives", () => {
  const render = (markdown, isStreaming, deferIncompleteTable = true) => renderToStaticMarkup(
    React.createElement(MarkdownBody, { isStreaming, deferIncompleteTable }, markdown),
  );
  const partial = "已查完。\n\n| 市场";
  assert.match(render(partial, true), /已查完/);
  assert.doesNotMatch(render(partial, true), /市场/);
  assert.doesNotMatch(render(partial + " | 说明 |\n| --", true), /市场/);
  assert.match(render(partial + " | 说明 |\n| --- | --- |\n| Haze | 已启用 |", true), /<table[\s\S]*市场[\s\S]*已启用/);
  assert.match(render(partial, false), /\| 市场/);
  assert.match(render(partial, true, false), /\| 市场/);
  assert.match(render("已查完。\n\n> | 市场", true), /\| 市场/);
});

test("opens non-file markdown links in a safe new tab", () => {
  const html = renderMarkdown("[docs](https://example.com/docs)");

  assert.match(
    html,
    /<a (?=[^>]*href="https:\/\/example\.com\/docs")(?=[^>]*target="_blank")(?=[^>]*rel="noopener noreferrer")[^>]*>docs<\/a>/,
  );
  assert.doesNotMatch(html, /\snode=/);
});

test("keeps local file markdown links in the app with file-type icons", () => {
  const html = renderMarkdown("[file](components/MarkdownBody.tsx)");

  assert.match(
    html,
    /<a(?=[^>]* href="components\/MarkdownBody\.tsx")(?=[^>]* class="markdown-file-link")[^>]*><span aria-hidden="true" class="markdown-file-link-icon"><span aria-hidden="true" class="material-file-icon"[^>]*><\/span><\/span>\u2060<span class="markdown-file-link-label">file<\/span><\/a>/,
  );
  assert.doesNotMatch(html, /target=|rel=|\snode=/);
});

test("opens Windows paths from Markdown links and inline code without exposing file URLs", () => {
  const html = renderMarkdown("[report](<E:/my files/report.json>) and `E:\\my files\\report.json` and [ `./report.json` ](./report.json)");
  assert.match(html, /href="\/api\/files\/E%3A\/my%20files\/report\.json\?type=download"/);
  assert.match(
    html,
    /<button(?=[^>]* class="markdown-file-link")[^>]*><span aria-hidden="true" class="markdown-file-link-icon"><span aria-hidden="true" class="material-file-icon"[^>]*><\/span><\/span>\u2060<span class="markdown-file-link-label"><code[^>]*>E:\\my files\\report\.json<\/code><\/span><\/button>/,
  );
  assert.equal((html.match(/<button/g) ?? []).length, 1, "a code label does not create a second trigger inside its link");
  assert.doesNotMatch(html, /href="[a-z]:/i);
});

test("makes inline filenames clickable with file-type icons and keeps code examples plain", () => {
  const html = renderMarkdown("Saved `report.xlsx` and `image_builder.py`. See `GET /api/result.json`.");
  assert.match(
    html,
    /<button(?=[^>]* class="markdown-file-link")[^>]*><span aria-hidden="true" class="markdown-file-link-icon"><span aria-hidden="true" class="material-file-icon"[^>]*><\/span><\/span>\u2060<span class="markdown-file-link-label"><code[^>]*>report\.xlsx<\/code><\/span><\/button>/,
  );
  assert.match(
    html,
    /<button(?=[^>]* class="markdown-file-link")[^>]*><span aria-hidden="true" class="markdown-file-link-icon"><span aria-hidden="true" class="material-file-icon"[^>]*><\/span><\/span>\u2060<span class="markdown-file-link-label"><code[^>]*>image_builder\.py<\/code><\/span><\/button>/,
  );
  assert.match(html, /<code[^>]*>GET \/api\/result\.json<\/code>\.<\/p>/);
});

test("does not wrap external links or linked local images with file-link icons", () => {
  const externalHtml = renderMarkdown("[docs](https://example.com/docs)");
  assert.doesNotMatch(externalHtml, /markdown-file-link|material-file-icon/);

  const imageLinkHtml = renderMarkdown("[![preview](chart.png)](chart.png)");
  assert.doesNotMatch(imageLinkHtml, /markdown-file-link|material-file-icon/);
  assert.match(imageLinkHtml, /<a[^>]*href="chart\.png"[^>]*><img /);
});

test("remote Markdown formats text without loading images or linking workspace resources", () => {
  const html = renderToStaticMarkup(React.createElement(MarkdownBody, { remote: true }, [
    "**Result** with `inline code`",
    "[attachment](/api/files/report.txt) and [docs](https://example.com/docs)",
    "![local image](preview.png) ![external image](https://example.com/image.png)",
    '<picture><source srcset="https://example.com/another.png"><img src="preview.png"></picture>',
  ].join("\n\n")));

  assert.match(html, /<strong>Result<\/strong>/);
  assert.match(html, /<code class="markdown-inline-code">inline code<\/code>/);
  assert.match(html, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(html, /local image.*external image/);
  assert.doesNotMatch(html, /<img|<source|\/api\/files\/|example\.com\/(?:image|another)\.png/);
});

test("keeps single-tilde CJK numeric ranges literal instead of striking them", () => {
  const html = renderMarkdown("5~7U 保证金 × 100~200倍杠杆");

  assert.doesNotMatch(html, /<del>/);
  assert.match(html, /5~7U/);
  assert.match(html, /100~200倍/);
});

test("still renders double-tilde strikethrough", () => {
  const html = renderMarkdown("~~gone~~");

  assert.match(html, /<del>gone<\/del>/);
});

test("renders LaTeX parenthesis delimiters as inline math", () => {
  const html = renderMarkdown(String.raw`射线为 \(r_c = K^{-1}p\)。`);

  assert.match(html, /class="katex"/);
  assert.match(html, /r_c/);
});

test("renders paired LaTeX bracket delimiters as display math", () => {
  const html = renderMarkdown(String.raw`\[
P(\lambda)=o_b+\lambda r_b
\]`);
  const oneLineHtml = renderMarkdown(String.raw`\[P(\lambda)=o_b+\lambda r_b\]`);

  assert.match(html, /class="katex-display"/);
  assert.match(html, /lambda/);
  assert.match(oneLineHtml, /class="katex-display"/);
});

test("leaves an unmatched LaTeX bracket delimiter unchanged", () => {
  const markdown = String.raw`before
\[
x + y
after`;

  assert.equal(normalizeDisplayMath(markdown), markdown);
});

test("does not normalize LaTeX delimiters inside Markdown code", () => {
  const markdown = "    \\(indented\\)\n\n`code\n\\(inline\\)`\n\n```text\n\\[\nfenced\n\\]\n```";

  assert.equal(normalizeDisplayMath(markdown), markdown);
});

test("does not normalize LaTeX delimiters inside raw HTML code", () => {
  const markdown = "<code>\\(inline\\)</code>\n\n<pre>\n\\(block\\)\n</pre>";

  assert.equal(normalizeDisplayMath(markdown), markdown);
});

test("does not normalize escaped delimiters or link destinations", () => {
  const escaped = String.raw`Literal: \\(x+y\\).`;
  const link = String.raw`[docs](https://example.com/\(manual\))`;

  assert.equal(normalizeDisplayMath(escaped), escaped);
  assert.equal(normalizeDisplayMath(link), link);
});
