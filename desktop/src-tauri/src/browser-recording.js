// The host treats every message from the page as untrusted recording data.
((config) => {
  const key = '__eurekaRecording';
  window[key]?.abort();
  delete window[key];
  if (!config || location.origin !== config.origin || window !== window.top || !window.chrome?.webview) return;
  const controller = new AbortController();
  window[key] = controller;
  const options = { capture: true, signal: controller.signal };
  const sentValues = new WeakMap();
  const sensitive = /password|passwd|captcha|verification|token|cookie|secret|authorization|credential|session.?id|one-time-code|密码|验证码|动态口令/i;
  const selector = el => {
    if (el.id && el.id.length <= 100) return { css: `#${CSS.escape(el.id)}` };
    const testId = el.getAttribute('data-testid');
    if (testId && testId.length <= 100) return { testId };
    const label = (el.getAttribute('aria-label') || [...(el.labels || [])].map(label => label.innerText).join(' ')).trim();
    if (label && label.length <= 100) return { label };
    const name = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    if (name && name.length <= 100 && el.matches('button, a, input[type="submit"], input[type="button"]')) {
      return { role: el.matches('a') ? 'link' : 'button', name };
    }
    return null;
  };
  const permitted = el => !el.matches('input[type="password"], input[type="hidden"], input[type="file"]')
    && !sensitive.test([el.id, el.name, el.autocomplete, el.getAttribute('aria-label'), ...(Array.from(el.labels || [], label => label.innerText))].join(' '));
  function send(kind, el, value) {
    if (!permitted(el)) return;
    const locator = selector(el);
    if (!locator) return;
    const label = el.getAttribute('aria-label') || [...(el.labels || [])].map(label => label.innerText).join(' ')
      || (kind === 'click' ? (el.innerText || el.value) : '') || el.name || el.id || el.localName;
    window.chrome.webview.postMessage(JSON.stringify({ eurekaRecording: config.id, kind, locator, label: label.trim().slice(0, 100), value }));
  }
  function fill(el) {
    if (!el.matches('textarea, input[type="text"], input:not([type]), input[type="search"], input[type="number"], input[type="date"]')) return;
    if (!permitted(el) || el.disabled || el.readOnly || !el.getClientRects().length || el.value.length > 256 || sentValues.get(el) === el.value) return;
    sentValues.set(el, el.value);
    send('fill', el, el.value);
  }
  function captureForm(form) {
    if (!form || form.querySelector('input[type="password"], [autocomplete="one-time-code"]')) return;
    for (const field of form.elements) {
      if (field.value) fill(field);
    }
  }
  if (config.api) document.addEventListener('input', event => {
    if (event.isTrusted && !event.isComposing && event.target instanceof Element) fill(event.target);
  }, options);
  document.addEventListener('change', event => {
    const el = event.target;
    if (!event.isTrusted || !(el instanceof Element)) return;
    if (el.matches('select') && el.value.length <= 256) send('select', el, el.value);
    else if (el.matches('input[type="checkbox"], input[type="radio"]')) send('check', el, el.checked);
    else fill(el);
  }, options);
  document.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const el = event.target.closest('button, a[href], input[type="submit"], input[type="button"], [role="button"]');
    if (!el) return;
    if (document.activeElement instanceof Element) fill(document.activeElement);
    if (el.type === 'submit') captureForm(el.form);
    send('click', el);
  }, options);
  document.addEventListener('keydown', event => {
    if (!event.isTrusted || event.repeat || event.key !== 'Enter' || !(event.target instanceof HTMLInputElement) || !permitted(event.target)) return;
    fill(event.target);
    captureForm(event.target.form);
    send('enter', event.target);
  }, options);
  return { active: true };
})
