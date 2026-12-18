// Temporary coordinate grid for model screenshots. Labels are viewport CSS pixels.
(() => {
  try {
    const id = '__eureka_visual_grid__';
    document.getElementById(id)?.remove();
    const root = document.createElement('div');
    root.id = id;
    root.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:2147483647;font:700 12px/1.1 Consolas,monospace;color:#c00000;';
    const add = (css, text) => {
      const el = document.createElement('div');
      el.style.cssText = css;
      if (text) el.textContent = text;
      root.appendChild(el);
    };
    const W = innerWidth, H = innerHeight;
    for (let x = 0; x <= W; x += 50) {
      const major = x % 100 === 0;
      add(`position:absolute;left:${x}px;top:0;width:1px;height:100%;background:rgba(200,0,0,${major ? 0.20 : 0.08});`);
      if (major && x + 34 < W) add(`position:absolute;left:${x + 2}px;top:1px;background:rgba(255,255,255,0.85);padding:1px 2px;`, String(x));
    }
    for (let y = 0; y <= H; y += 50) {
      const major = y % 100 === 0;
      add(`position:absolute;left:0;top:${y}px;height:1px;width:100%;background:rgba(200,0,0,${major ? 0.20 : 0.08});`);
      if (major && y > 12 && y + 14 < H) add(`position:absolute;left:1px;top:${y + 1}px;background:rgba(255,255,255,0.85);padding:1px 2px;`, String(y));
    }
    (document.body || document.documentElement).appendChild(root);
    return { ok: true };
  } catch {
    return { ok: false };
  }
})()
