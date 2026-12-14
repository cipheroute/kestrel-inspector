// Design System Extractor: collects semantic colors, typography scale, border radii, shadows, and spacing,
// and exports to CSS Variables, Tailwind Config, or W3C Design Tokens JSON. 100% local.

interface DesignSystemData {
  bgColors: string[];
  textColors: string[];
  borderColors: string[];
  typeScale: { label: string; family: string; size: number; weight: string; lineHeight: string }[];
  radii: string[];
  shadows: string[];
  spacings: string[];
}

function extractDesignSystem(): DesignSystemData {
  const clusterColors = (map: Map<string, { weight: number; lab: [number, number, number] }>, limit: number): string[] => {
    const sorted = [...map.entries()].sort((a, b) => b[1].weight - a[1].weight);
    const out: { hex: string; lab: [number, number, number] }[] = [];
    for (const [hex, info] of sorted) {
      if (out.some((c) => oklabDist(c.lab, info.lab) < 0.055)) continue;
      out.push({ hex, lab: info.lab });
      if (out.length >= limit) break;
    }
    return out.map((x) => x.hex);
  };

  const bgMap = new Map<string, { weight: number; lab: [number, number, number] }>();
  const txtMap = new Map<string, { weight: number; lab: [number, number, number] }>();
  const brdMap = new Map<string, { weight: number; lab: [number, number, number] }>();
  const typeMap = new Map<string, { family: string; size: number; weight: string; lineHeight: string; count: number }>();
  const radiiCounts = new Map<string, number>();
  const shadowCounts = new Map<string, number>();
  const spaceCounts = new Map<number, number>();

  const addC = (m: Map<string, { weight: number; lab: [number, number, number] }>, raw: string, w: number) => {
    const c = parseCssColor(raw);
    if (!c || c.a < 0.1) return;
    const hex = rgbaToHex(c);
    const prev = m.get(hex);
    if (prev) prev.weight += w;
    else m.set(hex, { weight: w, lab: rgbToOklab(c.r, c.g, c.b) });
  };

  walkElements(document.body || document.documentElement, (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return;
    const area = Math.min(r.width * r.height, 300000);
    addC(bgMap, cs.backgroundColor, area);
    addC(txtMap, cs.color, area * 0.5);
    if (parseFloat(cs.borderTopWidth) > 0) addC(brdMap, cs.borderTopColor, area * 0.3);

    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    if (hasText) {
      const sz = Math.round(parseFloat(cs.fontSize));
      const fam = cs.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
      const key = `${fam}|${sz}|${cs.fontWeight}`;
      const prev = typeMap.get(key);
      if (prev) prev.count++;
      else typeMap.set(key, { family: fam, size: sz, weight: cs.fontWeight, lineHeight: cs.lineHeight, count: 1 });
    }

    const rad = cs.borderRadius;
    if (rad && rad !== '0px' && !rad.includes(' ')) radiiCounts.set(rad, (radiiCounts.get(rad) ?? 0) + 1);
    if (cs.boxShadow && cs.boxShadow !== 'none') shadowCounts.set(cs.boxShadow, (shadowCounts.get(cs.boxShadow) ?? 0) + 1);
    for (const sp of [cs.paddingTop, cs.paddingLeft, cs.gap]) {
      const px = Math.round(parseFloat(sp));
      if (px >= 4 && px <= 128) spaceCounts.set(px, (spaceCounts.get(px) ?? 0) + 1);
    }
  }, 3500);

  const typeScale = [...typeMap.values()]
    .sort((a, b) => b.size - a.size || b.count - a.count)
    .slice(0, 8)
    .map((tItem, i) => ({
      label: `text-${i + 1}`,
      family: tItem.family,
      size: tItem.size,
      weight: tItem.weight,
      lineHeight: tItem.lineHeight,
    }));

  return {
    bgColors: clusterColors(bgMap, 6),
    textColors: clusterColors(txtMap, 6),
    borderColors: clusterColors(brdMap, 4),
    typeScale,
    radii: [...radiiCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k),
    shadows: [...shadowCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k),
    spacings: [...spaceCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => `${k}px`).sort((a, b) => parseInt(a) - parseInt(b)),
  };
}

function mountTokens(ctx: ToolCtx): () => void {
  const ds = extractDesignSystem();
  const rootTokens = extractRootColorTokens();
  let showDrift = false;
  let driftBoxes: HTMLElement[] = [];
  const driftList = h('div', { style: 'display:flex;flex-direction:column;gap:6px' });

  function clearDrift(): void {
    driftBoxes.forEach((b) => b.remove());
    driftBoxes = [];
    clear(driftList);
  }

  function scanDrift(): void {
    clearDrift();
    if (!showDrift) return;

    // Target palette: prefer :root CSS tokens; fall back to top semantic colors if site has < 2 tokens.
    const targets: { hex: string; label: string; lab: [number, number, number] }[] = [];
    for (const [hex, names] of rootTokens.entries()) {
      const c = parseCssColor(hex);
      if (c) targets.push({ hex, label: `var(${names[0]})`, lab: rgbToOklab(c.r, c.g, c.b) });
    }
    if (targets.length < 2) {
      for (const hex of [...ds.bgColors, ...ds.textColors]) {
        if (targets.some((tItem) => tItem.hex === hex)) continue;
        const c = parseCssColor(hex);
        if (c) targets.push({ hex, label: hex, lab: rgbToOklab(c.r, c.g, c.b) });
      }
    }
    if (!targets.length) return;
    const tokenSet = new Set(targets.map((tItem) => tItem.hex));
    tokenSet.add('#000000');
    tokenSet.add('#FFFFFF');

    const offenders: { el: Element; actual: string; nearest: string }[] = [];
    walkElements(document.body || document.documentElement, (el) => {
      if (driftBoxes.length >= 120) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > window.innerHeight) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;

      for (const raw of [cs.color, cs.backgroundColor]) {
        const c = parseCssColor(raw);
        if (!c || c.a < 0.5) continue;
        const hex = rgbaToHex(c);
        if (tokenSet.has(hex)) continue;
        const lab = rgbToOklab(c.r, c.g, c.b);
        let best = targets[0];
        let bestD = oklabDist(lab, best.lab);
        for (let i = 1; i < targets.length; i++) {
          const d = oklabDist(lab, targets[i].lab);
          if (d < bestD) { bestD = d; best = targets[i]; }
        }
        // Only flag noticeable drift (not rounding delta < 0.015)
        if (bestD < 0.015) continue;
        offenders.push({ el, actual: hex, nearest: best.label });
        const b = h('div', { class: 'driftbox', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` },
          h('span', null, `${hex} → ${best.label}`));
        ctx.layer.append(b);
        driftBoxes.push(b);
        break;
      }
    }, 3500);

    driftList.append(
      h('p', { class: 'lbl', style: 'margin:0' }, `${tr('Отклонения от токенов', 'Off-token drift')} · ${offenders.length}`),
      offenders.length
        ? h('div', { class: 'outline' }, offenders.slice(0, 25).map((o) => {
            const item = h('button', { class: 'oitem' }, badge(`${o.actual}→${o.nearest}`, 'warn'), elementLabel(o.el));
            item.addEventListener('click', () => o.el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
            return item;
          }))
        : h('p', { class: 'muted' }, tr('Все видимые цвета совпадают с токенами.', 'All visible colors match design tokens.')),
    );
  }

  let driftTimer = 0;
  const onScroll = () => { if (showDrift) { clearTimeout(driftTimer); driftTimer = window.setTimeout(scanDrift, 80); } };
  window.addEventListener('scroll', onScroll, true);

  const toCssVars = (): string => {
    const lines = [':root {'];
    ds.bgColors.forEach((c, i) => lines.push(`  --color-bg-${i + 1}: ${c};`));
    ds.textColors.forEach((c, i) => lines.push(`  --color-text-${i + 1}: ${c};`));
    ds.borderColors.forEach((c, i) => lines.push(`  --color-border-${i + 1}: ${c};`));
    ds.radii.forEach((r, i) => lines.push(`  --radius-${i + 1}: ${r};`));
    ds.shadows.forEach((s, i) => lines.push(`  --shadow-${i + 1}: ${s};`));
    ds.spacings.forEach((s, i) => lines.push(`  --space-${i + 1}: ${s};`));
    lines.push('}');
    return lines.join('\n');
  };

  const toTailwind = (): string => {
    const colors: Record<string, string> = {};
    ds.bgColors.forEach((c, i) => { colors[`bg-${i + 1}`] = c; });
    ds.textColors.forEach((c, i) => { colors[`text-${i + 1}`] = c; });
    const borderRadius: Record<string, string> = {};
    ds.radii.forEach((r, i) => { borderRadius[`r-${i + 1}`] = r; });
    const boxShadow: Record<string, string> = {};
    ds.shadows.forEach((s, i) => { boxShadow[`s-${i + 1}`] = s; });
    return `theme: {\n  extend: ${JSON.stringify({ colors, borderRadius, boxShadow }, null, 2).replace(/\n/g, '\n  ')}\n}`;
  };

  const toW3cJson = (): string => {
    const tokenObj = {
      color: {
        bg: Object.fromEntries(ds.bgColors.map((c, i) => [`bg-${i + 1}`, { $type: 'color', $value: c }])),
        text: Object.fromEntries(ds.textColors.map((c, i) => [`text-${i + 1}`, { $type: 'color', $value: c }])),
      },
      dimension: {
        radius: Object.fromEntries(ds.radii.map((r, i) => [`radius-${i + 1}`, { $type: 'dimension', $value: r }])),
        spacing: Object.fromEntries(ds.spacings.map((s, i) => [`space-${i + 1}`, { $type: 'dimension', $value: s }])),
      },
      typography: Object.fromEntries(ds.typeScale.map((ts) => [ts.label, { $type: 'typography', $value: { fontFamily: ts.family, fontSize: `${ts.size}px`, fontWeight: ts.weight } }])),
    };
    return JSON.stringify(tokenObj, null, 2);
  };

  const toDesignMd = (): string => {
    const fmtColor = (hex: string) => {
      const c = parseCssColor(hex);
      const oklch = c ? formatOklch(c.r, c.g, c.b) : '';
      const tok = rootTokens.get(hex)?.[0];
      return `- \`${hex}\`${oklch ? ` / \`${oklch}\`` : ''}${tok ? ` — \`var(${tok})\`` : ''}`;
    };
    return [
      `# DESIGN.md — ${location.hostname}`,
      `Source: ${location.href}`,
      '',
      '## 1. Color Palette',
      '### Backgrounds',
      ...ds.bgColors.map(fmtColor),
      '### Text',
      ...ds.textColors.map(fmtColor),
      ...(ds.borderColors.length ? ['### Borders', ...ds.borderColors.map(fmtColor)] : []),
      '',
      '## 2. Typography Scale',
      ...ds.typeScale.map((ts) => `- **${ts.label}**: \`${ts.family}\`, \`${ts.size}px\`, weight \`${ts.weight}\`, line-height \`${ts.lineHeight}\``),
      '',
      '## 3. Geometry & Spacing',
      `- **Border radii**: ${ds.radii.map((r) => `\`${r}\``).join(', ') || 'none'}`,
      `- **Spacing scale**: ${ds.spacings.map((s) => `\`${s}\``).join(', ') || 'none'}`,
      ...(ds.shadows.length ? ['', '## 4. Shadows', ...ds.shadows.map((s) => `- \`${s}\``)] : []),
      '',
      '## AI Agent Rules',
      '- Reuse ONLY the tokens and scale values above. Do not introduce hardcoded hex colors outside this palette.',
    ].join('\n');
  };

  const swatches = (title: string, list: string[]) => list.length
    ? h('div', { class: 'tcard' },
        h('span', { style: 'font-size:12px;color:var(--muted)' }, title),
        h('div', { class: 'swrow' }, list.map((hex) => h('button', { class: 'swb', style: `background:${hex}`, title: hex, onclick: () => copyText(hex) }))))
    : null;

  const status = h('p', { class: 'note', style: 'margin:0' });
  const copyFmt = (label: string, fn: () => string) => button(label, async () => {
    if (await copyText(fn())) status.textContent = `${label}: ${t('copied')}`;
  }, { icon: 'copy' });

  ctx.body.append(
    section(tr('Семантическая палитра', 'Semantic palette'),
      swatches(tr('Фоны', 'Backgrounds'), ds.bgColors),
      swatches(tr('Текст', 'Text'), ds.textColors),
      swatches(tr('Границы', 'Borders'), ds.borderColors)),
    ...(ds.typeScale.length ? [section(tr('Типографика', 'Typography'),
      h('div', { class: 'plist' }, ds.typeScale.map((ts) =>
        h('div', { class: 'prow' },
          h('span', { class: 'pk' }, `${ts.size}px · w${ts.weight}`),
          h('span', { class: 'pv' }, ts.family)))))] : []),
    section(tr('Геометрия и отступы', 'Geometry & spacing'),
      h('div', { class: 'kv' }, h('span', null, 'border-radius'), h('b', null, ds.radii.join(' · ') || '—')),
      h('div', { class: 'kv', style: 'margin-top:6px' }, h('span', null, 'spacing'), h('b', null, ds.spacings.join(' · ') || '—'))),
    section(tr('Детектор дрейфа стилей', 'Design drift detector'),
      switchRow(tr('Найти «левые» цвета мимо токенов', 'Highlight off-token colors'), showDrift, (on) => { showDrift = on; scanDrift(); }),
      driftList),
    section(tr('Экспорт дизайн-системы', 'Export design system'),
      h('div', { class: 'btnrow' },
        copyFmt('DESIGN.md', toDesignMd),
        copyFmt('CSS Vars', toCssVars),
        copyFmt('Tailwind', toTailwind),
        button('W3C JSON', () => downloadBlob(new Blob([toW3cJson()], { type: 'application/json' }), `${location.hostname}-tokens.json`), { icon: 'download', primary: true }))),
    status,
  );

  return () => {
    window.removeEventListener('scroll', onScroll, true);
    clearDrift();
  };
}
