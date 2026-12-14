// Color picker: native EyeDropper (Chromium) + canvas loupe (Firefox/Chromium),
// CSS Color 4 / OKLCH support, Oklab area-weighted palette, :root design tokens, and WCAG contrast.

function toHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let hue = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue *= 60;
  }
  return [Math.round(hue), Math.round(s * 100), Math.round(l * 100)];
}

function pagePalette(limit = 14): string[] {
  const areaByHex = new Map<string, { weight: number; lab: [number, number, number] }>();
  walkElements(document.body || document.documentElement, (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const area = Math.min(r.width * r.height, 400000);
    for (const [raw, factor] of [[cs.backgroundColor, 1], [cs.color, 0.35], [cs.borderTopColor, 0.2]] as const) {
      const c = parseCssColor(raw);
      if (!c || c.a < 0.1) continue;
      const hex = rgbaToHex(c);
      const prev = areaByHex.get(hex);
      if (prev) prev.weight += area * factor;
      else areaByHex.set(hex, { weight: area * factor, lab: rgbToOklab(c.r, c.g, c.b) });
    }
  }, 3500);

  const sorted = [...areaByHex.entries()].sort((a, b) => b[1].weight - a[1].weight);
  const clusters: { hex: string; lab: [number, number, number] }[] = [];
  for (const [hex, info] of sorted) {
    if (clusters.some((cl) => oklabDist(cl.lab, info.lab) < 0.055)) continue;
    clusters.push({ hex, lab: info.lab });
    if (clusters.length >= limit) break;
  }
  return clusters.map((c) => c.hex);
}

function mountPipette(ctx: ToolCtx): () => void {
  const src = document.createElement('canvas');
  const srcCtx = src.getContext('2d', { willReadFrequently: true })!;
  let ready = false;
  let alive = true;
  let grabSeq = 0;
  let scaleX = 1;
  let scaleY = 1;
  let picked: string | null = settings.colorHistory[0] ?? null;
  let regrabTimer = 0;
  const palette = pagePalette();
  const tokens = extractRootColorTokens();
  const tokenHexes = [...tokens.keys()].slice(0, 14);

  const cap = ctx.addCapture();
  const loupeCanvas = h('canvas', { width: '132', height: '132' });
  const loupeLabel = h('span', null, '');
  const loupe = h('div', { class: 'loupe', style: 'display:none' }, loupeCanvas, loupeLabel);
  ctx.layer.append(loupe);
  const lctx = loupeCanvas.getContext('2d')!;

  function pick(hex: string): void {
    picked = hex.toUpperCase();
    settings.colorHistory = [picked, ...settings.colorHistory.filter((c) => c !== picked)].slice(0, 12);
    saveSettings();
    copyText(picked);
    renderBody();
  }

  function swatches(list: string[]): HTMLElement {
    return h('div', { class: 'swrow' }, list.map((hex) => {
      const names = tokens.get(hex);
      const title = names?.length ? `${hex} · ${names[0]}` : hex;
      const b = h('button', { class: 'swb', style: `background:${hex}`, title, 'aria-label': title });
      b.addEventListener('click', () => pick(hex));
      return b;
    }));
  }

  function renderBody(status?: string): void {
    clear(ctx.body);
    if ('EyeDropper' in window) {
      const edBtn = button(tr('Нативная пипетка (EyeDropper)', 'Native EyeDropper'), async () => {
        try {
          const ED = (window as unknown as { EyeDropper: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper;
          const res = await new ED().open();
          if (res?.sRGBHex) pick(res.sRGBHex);
        } catch { /* cancelled */ }
      }, { icon: 'pipette' });
      ctx.body.append(edBtn);
    }
    if (status) ctx.body.append(h('p', { class: 'muted' }, status));
    if (picked) {
      const [r, g, b] = hexToRgb(picked);
      const [hh, s, l] = rgbToHsl(r, g, b);
      const oklch = formatOklch(r, g, b);
      const matchedTokens = tokens.get(picked);
      const formats = [
        picked,
        `rgb(${r}, ${g}, ${b})`,
        `hsl(${hh}, ${s}%, ${l}%)`,
        oklch,
        ...(matchedTokens?.length ? [`var(${matchedTokens[0]})`] : []),
      ];

      const fg: ProbeRGBA = { r, g, b, a: 1 };
      const cWhite = contrastRatio(fg, { r: 255, g: 255, b: 255, a: 1 });
      const cBlack = contrastRatio(fg, { r: 0, g: 0, b: 0, a: 1 });
      const prevHex = settings.colorHistory[1];
      let pairRow: HTMLElement | null = null;
      if (prevHex && prevHex !== picked) {
        const [pr, pg, pb] = hexToRgb(prevHex);
        const cPair = contrastRatio(fg, { r: pr, g: pg, b: pb, a: 1 });
        pairRow = h('div', { class: 'kv' },
          h('span', null, `${tr('С предыдущим', 'Vs previous')} (${prevHex})`),
          badge(`${cPair.toFixed(2)}:1 ${wcagGrade(cPair)}`, wcagGrade(cPair) === 'FAIL' ? 'bad' : 'ok'));
      }

      ctx.body.append(
        h('div', { class: 'big' }, h('div', { class: 'bigsw', style: `background:${picked}` }),
          h('div', { class: 'fmeta' },
            h('span', null, t('current')),
            h('b', { style: 'font-family:var(--mono);font-size:15px' }, picked),
            matchedTokens?.length ? h('span', { style: 'font-family:var(--mono)' }, matchedTokens.slice(0, 2).join(', ')) : null)),
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          formats.map((f) => h('div', { class: 'fmt' }, h('span', null, f), copyButton(() => f, t('copy'))))),
        section(tr('Контраст WCAG', 'WCAG Contrast'),
          h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
            h('div', { class: 'kv' }, h('span', null, tr('На белом (#FFF)', 'On white (#FFF)')), badge(`${cWhite.toFixed(2)}:1 ${wcagGrade(cWhite)}`, wcagGrade(cWhite) === 'FAIL' ? 'bad' : 'ok')),
            h('div', { class: 'kv' }, h('span', null, tr('На чёрном (#000)', 'On black (#000)')), badge(`${cBlack.toFixed(2)}:1 ${wcagGrade(cBlack)}`, wcagGrade(cBlack) === 'FAIL' ? 'bad' : 'ok')),
            pairRow)),
      );
    } else if (!status) {
      ctx.body.append(h('p', { class: 'muted' }, t('noColorYet')));
    }
    if (settings.colorHistory.length) ctx.body.append(h('div', null, h('p', { class: 'lbl' }, t('recent')), swatches(settings.colorHistory)));
    if (tokenHexes.length) ctx.body.append(h('div', null, h('p', { class: 'lbl' }, tr('Токены (:root)', 'Design tokens (:root)')), swatches(tokenHexes)));
    if (palette.length) ctx.body.append(h('div', null, h('p', { class: 'lbl' }, t('pagePalette')), swatches(palette)));
  }

  async function grab(): Promise<void> {
    const seq = ++grabSeq;
    ready = false;
    loupe.style.display = 'none';
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    if (!alive || seq !== grabSeq) return;
    let res: { ok: boolean; url?: string } | undefined;
    try {
      res = await chrome.runtime.sendMessage({ type: 'capture' });
    } catch {
      res = undefined;
    }
    if (!alive || seq !== grabSeq) return;
    if (!res?.ok || !res.url) { renderBody(t('captureFail')); return; }
    const img = new Image();
    img.src = res.url;
    await img.decode();
    if (!alive || seq !== grabSeq) return;
    src.width = img.naturalWidth;
    src.height = img.naturalHeight;
    srcCtx.drawImage(img, 0, 0);
    scaleX = img.naturalWidth / Math.max(1, window.innerWidth);
    scaleY = img.naturalHeight / Math.max(1, window.innerHeight);
    ready = true;
  }

  const scheduleGrab = (delay = 180) => {
    ready = false;
    loupe.style.display = 'none';
    clearTimeout(regrabTimer);
    regrabTimer = window.setTimeout(grab, delay);
  };
  const onMove = () => scheduleGrab(60);
  const onResize = () => scheduleGrab(200);
  ctx.body.addEventListener('kestrel-move', onMove);
  window.addEventListener('resize', onResize);

  function colorAt(x: number, y: number): string {
    const px = Math.max(0, Math.min(src.width - 1, Math.floor(x * scaleX)));
    const py = Math.max(0, Math.min(src.height - 1, Math.floor(y * scaleY)));
    const d = srcCtx.getImageData(px, py, 1, 1).data;
    return toHex(d[0], d[1], d[2]);
  }

  cap.addEventListener('mousemove', (e) => {
    if (!ready) return;
    const px = Math.floor(e.clientX * scaleX), py = Math.floor(e.clientY * scaleY);
    lctx.imageSmoothingEnabled = false;
    lctx.clearRect(0, 0, 132, 132);
    lctx.drawImage(src, px - 5, py - 5, 11, 11, 0, 0, 132, 132);
    lctx.strokeStyle = '#fff';
    lctx.lineWidth = 2;
    lctx.strokeRect(60, 60, 12, 12);
    const hex = colorAt(e.clientX, e.clientY);
    loupeLabel.textContent = hex;
    const left = e.clientX + 150 > window.innerWidth ? e.clientX - 150 : e.clientX + 18;
    const top = e.clientY + 170 > window.innerHeight ? e.clientY - 170 : e.clientY + 18;
    loupe.style.cssText = `display:flex;left:${left}px;top:${top}px`;
  });
  cap.addEventListener('mouseleave', () => { loupe.style.display = 'none'; });
  cap.addEventListener('click', (e) => { if (ready) pick(colorAt(e.clientX, e.clientY)); });
  cap.addEventListener('wheel', (e) => {
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
    window.scrollBy(e.deltaX * k, e.deltaY * k);
    scheduleGrab(250);
  }, { passive: true });

  renderBody();
  grab();

  return () => {
    alive = false;
    clearTimeout(regrabTimer);
    ctx.body.removeEventListener('kestrel-move', onMove);
    window.removeEventListener('resize', onResize);
    loupe.remove();
  };
}
