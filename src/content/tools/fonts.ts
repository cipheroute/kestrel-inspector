// Fonts: real rendered family resolution via document.fonts, @font-face file sizes,
// type scale strip, live editable preview, and Shadow DOM + TreeWalker scan (ignoring <script>/<style>).

interface FontGroup {
  family: string;
  stack: string;
  weights: Set<string>;
  elements: Element[];
  loaded: boolean;
  urls: string[];
  bytes: number;
}

function collectFontFaceUrls(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) {
      if (typeof CSSFontFaceRule === 'undefined' || !(rule instanceof CSSFontFaceRule)) continue;
      const fam = rule.style.getPropertyValue('font-family').replace(/^["']|["']$/g, '').trim();
      const src = rule.style.getPropertyValue('src');
      if (!fam || !src) continue;
      const urls = [...src.matchAll(/url\(["']?([^"')]+)["']?\)/g)].map((m) => m[1]);
      if (urls.length) {
        const list = map.get(fam) ?? [];
        for (const u of urls) {
          try {
            const abs = new URL(u, sheet.href || location.href).href;
            if (!list.includes(abs)) list.push(abs);
          } catch { /* ignore */ }
        }
        map.set(fam, list);
      }
    }
  }
  return map;
}

function scanFonts(): { groups: FontGroup[]; sizes: number[] } {
  const loadedFaces = new Set<string>();
  try {
    document.fonts.forEach((f) => {
      if (f.status === 'loaded') loadedFaces.add(f.family.replace(/^["']|["']$/g, '').toLowerCase());
    });
  } catch { /* ignore */ }

  const faceUrls = collectFontFaceUrls();
  const perfByUrl = new Map<string, number>();
  for (const r of getPerfResources()) {
    if (r.initiatorType === 'css' || /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(r.name)) {
      perfByUrl.set(r.name, r.transferSize || r.decodedBodySize || 0);
    }
  }

  const groups = new Map<string, FontGroup>();
  const sizeSet = new Set<number>();

  const resolveActualFamily = (stack: string, weight: string, size: string): { family: string; loaded: boolean } => {
    const parts = stack.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    for (const p of parts) {
      const low = p.toLowerCase();
      if (loadedFaces.has(low)) return { family: p, loaded: true };
      try {
        if (document.fonts && document.fonts.check(`${weight} ${size} "${p}"`) && !['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy'].includes(low)) {
          return { family: p, loaded: false };
        }
      } catch { /* ignore */ }
    }
    return { family: parts[0] || 'system-ui', loaded: loadedFaces.has((parts[0] || '').toLowerCase()) };
  };

  walkElements(document.body || document.documentElement, (el) => {
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    if (!hasText) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const sz = Math.round(parseFloat(cs.fontSize));
    if (sz > 0) sizeSet.add(sz);
    const stack = cs.fontFamily;
    const { family, loaded } = resolveActualFamily(stack, cs.fontWeight, cs.fontSize);
    let g = groups.get(family);
    if (!g) {
      const urls = faceUrls.get(family) ?? [];
      const bytes = urls.reduce((acc, u) => acc + (perfByUrl.get(u) ?? 0), 0);
      groups.set(family, (g = { family, stack, weights: new Set(), elements: [], loaded, urls, bytes }));
    }
    g.weights.add(cs.fontWeight);
    g.elements.push(el);
  }, 6000);

  return {
    groups: [...groups.values()].sort((a, b) => b.elements.length - a.elements.length),
    sizes: [...sizeSet].sort((a, b) => b - a).slice(0, 12),
  };
}

function mountFonts(ctx: ToolCtx): () => void {
  const { groups, sizes } = scanFonts();
  let selected: FontGroup | null = null;
  let sample = 'Аа Bb 123';
  let boxes: HTMLElement[] = [];

  function clearBoxes(): void { boxes.forEach((b) => b.remove()); boxes = []; }
  function drawBoxes(): void {
    clearBoxes();
    if (!selected) return;
    for (const el of selected.elements.slice(0, 80)) {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || !r.width) continue;
      const b = h('div', { class: 'hl soft', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` });
      ctx.layer.append(b);
      boxes.push(b);
    }
  }

  const listBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  const sampleInp = h('input', { class: 'inp', type: 'text', value: sample, placeholder: tr('Текст примера…', 'Preview sample…') }) as HTMLInputElement;
  sampleInp.addEventListener('input', () => {
    sample = sampleInp.value || 'Аа';
    renderList();
  });

  function renderList(): void {
    clear(listBox);
    for (const g of groups) {
      const row = h('button', { class: g === selected ? 'frow on' : 'frow' },
        h('div', { class: 'fs', style: `font-family:${g.stack};font-size:15px` }, sample.slice(0, 6)),
        h('div', { class: 'fmeta', style: 'flex:1' },
          h('div', { style: 'display:flex;align-items:center;gap:6px;flex-wrap:wrap' },
            h('b', null, g.family),
            g.loaded ? badge('web', 'ok') : badge('sys', 'info'),
            g.bytes > 0 ? badge(formatBytes(g.bytes), 'info') : null),
          h('span', null, `${[...g.weights].sort().join(', ')} · ${g.elements.length} ${t('elements')}`)),
        g.urls[0] ? copyButton(() => g.urls[0], tr('Копировать URL шрифта', 'Copy font URL')) : null);
      row.addEventListener('click', () => { selected = selected === g ? null : g; renderList(); drawBoxes(); });
      listBox.append(row);
    }
  }

  ctx.body.append(
    h('p', { class: 'lbl', style: 'margin:0' }, `${t('fontsOn')} · ${groups.length}`),
    ...(sizes.length ? [h('div', { class: 'kv' }, h('span', null, tr('Шкала (px)', 'Scale (px)')), h('b', null, sizes.join(' · ')))] : []),
    sampleInp,
    listBox,
    h('p', { class: 'note', style: 'margin:0' }, t('fontsHint')),
  );

  const onScroll = () => drawBoxes();
  window.addEventListener('scroll', onScroll, true);
  renderList();
  return () => { window.removeEventListener('scroll', onScroll, true); clearBoxes(); };
}
