// No model-provided code or selectors. Run before capture and again before input.
(() => {
  const safeVisible = el => {
    try {
      if (!el.getClientRects().length) return false;
      const view = el.ownerDocument?.defaultView || window;
      const style = view.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
    } catch { return false; }
  };
  const challengeText = /captcha|recaptcha|hcaptcha|turnstile|geetest|verify your identity|verify you are human|security check|人机验证|滑动验证|安全验证|请完成验证|拖动滑块|验证码|短信校验|身份验证|两步验证|二次验证|动态口令/i;
  const sliderText = /(?:按住滑块|拖动滑块|向右滑动|滑动验证|滑块验证|滑块拼图|拖动[^。\n]{0,12}滑块|slide to verify|slide right|drag the slider)/i;
  const clickText = /(?:点选验证|点选|按顺序点击|按顺序选择|依次点击|点击图中|点击文字|图形验证码|select all (?:matching|images|squares)|click in order|click the characters)/i;
  const iframeHint = /(?:captcha|baxia|sufei|nc_|verifycenter|geetest|turnstile|recaptcha|hcaptcha|punish|secsdk|slider|challenge|verify)/i;
  const classHint = /(?:nc_wrapper|nc-container|nc_1|baxia|captcha|slider-verify|verify-bar|verify-modal|geetest|secsdk|vc_captcha|sm-pop-inner|captcha_verify|click[-_]?captcha|word[-_]?order|point[-_]?captcha)/i;
  const sliderAttr = /(?:slider|nc_wrapper|nc-container|nc_1|geetest|baxia|verify-bar|slide-verify)/i;
  const clickAttr = /(?:click[-_]?captcha|word[-_]?order|icon[-_]?click|point[-_]?captcha)/i;
  const secretSelector = 'input[type=password],input[autocomplete="one-time-code"],input[autocomplete^="cc-"],input[type=file],input[autocomplete=username]';
  const host = String(location.hostname || '').toLowerCase();
  const loginPath = /(?:^|[./_-])(?:login|signin|captcha|challenge|verify)(?:[./_?#-]|$)/i.test(host + location.pathname)
    || /^(?:login|signin|verify|sec|captcha|passport|sso|auth)/i.test(host);

  const all = [];
  const collect = (root, depth) => {
    if (!root || depth > 4 || all.length >= 3000) return;
    let nodes;
    try { nodes = root.querySelectorAll('*'); } catch { return; }
    for (const el of nodes) {
      if (all.length >= 3000) return;
      all.push(el);
      if (el.shadowRoot) collect(el.shadowRoot, depth + 1);
      if (el.tagName === 'IFRAME') {
        try { if (el.contentDocument) collect(el.contentDocument, depth + 1); } catch { /* cross-origin frame */ }
      }
    }
  };
  collect(document, 0);

  let textSignal = challengeText.test(document.body?.innerText || '') || sliderText.test(document.body?.innerText || '') || clickText.test(document.body?.innerText || '');
  let attrSignal = false, sliderAttrMatch = false, clickAttrMatch = false;
  let secretVisible = false, frameVisible = false, passwordVisible = false;
  const leafTexts = [];
  for (const el of all) {
    if (el.shadowRoot || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
    if (!safeVisible(el)) continue;
    const tag = el.tagName;
    const idClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
    if (tag === 'IFRAME') {
      const src = el.getAttribute('src') || el.getAttribute('title') || '';
      if (iframeHint.test(src)) {
        attrSignal = true;
        if (sliderAttr.test(src)) sliderAttrMatch = true;
        if (clickAttr.test(src)) clickAttrMatch = true;
      }
      if (!el.contentDocument && el.clientWidth >= 150 && el.clientHeight >= 50) frameVisible = true;
      if (textSignal && iframeHint.test(src)) attrSignal = true;
    } else {
      if (classHint.test(idClass)) {
        attrSignal = true;
        if (sliderAttr.test(idClass)) sliderAttrMatch = true;
        if (clickAttr.test(idClass)) clickAttrMatch = true;
      }
      try {
        if (el.matches(secretSelector)) {
          secretVisible = true;
          if ((el.getAttribute('type') || '').toLowerCase() === 'password') passwordVisible = true;
        }
      } catch { /* ignore pseudo/unsupported selectors */ }
      if (el.children.length === 0) {
        const text = (el.textContent || '').trim();
        if (text.length >= 2 && text.length <= 120 && leafTexts.length < 400) leafTexts.push(text);
      }
    }
  }
  const leafText = leafTexts.join('\n');
  if (!textSignal && leafText) {
    textSignal = challengeText.test(leafText) || sliderText.test(leafText) || clickText.test(leafText);
  }
  const sample = `${document.body?.innerText || ''}\n${leafText}`;
  const blocked = loginPath || textSignal || attrSignal || secretVisible || frameVisible;
  const present = textSignal || attrSignal;
  const kind = !present
    ? null
    : sliderText.test(sample) || sliderAttrMatch
      ? 'slider'
      : clickText.test(sample) || clickAttrMatch
        ? 'click'
        : 'unknown';
  const focus = document.activeElement;
  const editable = !!focus && !focus.matches(secretSelector) && !focus.disabled && !focus.readOnly &&
    (focus.isContentEditable || focus.matches('textarea,input:not([type]),input[type=text],input[type=search],input[type=number]'));
  const width = innerWidth, height = innerHeight;
  // Detect layout shifts, document changes and nested scrolling without returning form values.
  const layout = [...document.querySelectorAll('a,button,input,textarea,canvas,iframe,[role],[contenteditable]')]
    .slice(0,500).map(el => {
      const r = el.getBoundingClientRect();
      return [el.localName,el===focus,Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)];
    });
  return {
    blocked,
    challenge: { present, kind },
    sensitive: { login: loginPath, secret: secretVisible, password: passwordVisible, frame: frameVisible },
    editable, width, height, layout, scrollX, scrollY, scale: devicePixelRatio, time: performance.timeOrigin,
  };
})()
