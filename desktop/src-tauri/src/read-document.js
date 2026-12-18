// Fixed read-only snapshot of rendered content, including rows outside the viewport.
(() => {
  const lines = [];
  const limitations = new Set(['rendered-content-only', 'input-values-omitted']);
  let length = 0, visited = 0, truncated = false;
  const clean = text => text.replace(/https?:\/\/[^\s<>"']+/gi, raw => {
    try { const url = new URL(raw); return url.origin + url.pathname; } catch { return '[URL]'; }
  }).replace(/\s+/g, ' ').trim();

  function append(text) {
    if (truncated || length >= 36000) { truncated = true; return; }
    const value = clean(text);
    if (!value) return;
    const remaining = 36000 - length;
    if (value.length > remaining) truncated = true;
    lines.push(value.slice(0, remaining));
    length += value.length + 1;
  }

  function visit(node, depth) {
    if (truncated) return;
    if (++visited > 30000 || depth > 100 || length >= 36000) {
      truncated = true;
      return;
    }
    if (node.nodeType === 3) {
      append(node.data);
      return;
    }
    if (node.nodeType !== 1 || node.matches('script,style,noscript,template,input,textarea,select,[hidden],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),[role="textbox"]')) return;
    const style = node.ownerDocument.defaultView.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0' || style.contentVisibility === 'hidden') return;
    if (node.localName === 'iframe') {
      try {
        const doc = node.contentDocument;
        if (doc?.body && doc.location.origin === location.origin) return visit(doc.body, depth + 1);
      } catch { /* Cross-origin frame. */ }
      limitations.add('unread-frame');
      return;
    }
    const start = lines.length;
    const root = node.shadowRoot || node;
    const assigned = node.localName === 'slot' ? node.assignedNodes({ flatten: true }) : [];
    for (const child of assigned.length ? assigned : root.childNodes) {
      visit(child, depth + 1);
      if (truncated) break;
    }
    if (truncated) return;
    if (lines.length === start && node.matches('a,button,img,[role="button"]')) {
      append(node.getAttribute('aria-label') || node.getAttribute('alt') || node.title || '');
    }
    // Keep identifiers next to their labels without exposing arbitrary URL parameters.
    if (node.matches('a[href]')) {
      try {
        const url = new URL(node.getAttribute('href'), node.baseURI);
        if (/^https?:$/.test(url.protocol)) {
          for (const [key, value] of url.searchParams) {
            if (/^(?:(?:item|product|goods|sku|auction)[_-]?)?id$/i.test(key) && /^\d{1,32}$/.test(value)) append(key + '=' + value);
          }
          const pathId = url.pathname.match(/\/(\d{4,32})(?:\.html?)?\/?$/i);
          if (pathId) append('link ID=' + pathId[1]);
        }
      } catch { /* Ignore malformed links. */ }
    }
    if (lines.length > start && node.matches('tr,li,[role="row"],[role="listitem"],p,h1,h2,h3')) {
      lines.push('\n');
      length += 2;
    }
  }

  visit(document.body || document.documentElement, 0);
  if (truncated) limitations.add('truncated');
  return { title: clean(document.title).slice(0, 200), url: location.origin + location.pathname,
    text: lines.join(' ').replace(/ *\n[ \n]*/g, '\n').trim(), limitations: [...limitations] };
})()
