// CSS inspector: Shadow DOM piercing, visual box-model & redline distances,
// CSSOM rule matcher + default-diff engine, pseudo-elements, WCAG contrast, and keyboard DOM navigation.

const CSS_INSPECT_PROPS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'z-index',
  'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap',
  'grid-template-columns', 'grid-template-rows',
  'width', 'height', 'min-width', 'max-width', 'margin', 'padding', 'box-sizing',
  'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align',
  'color', 'background-color', 'background-image', 'border', 'border-radius', 'box-shadow',
  'opacity', 'transform', 'filter', 'backdrop-filter', 'overflow', 'object-fit', 'aspect-ratio', 'cursor', 'transition',
];
const CSS_COLOR_PROPS = new Set(['color', 'background-color']);
const CSS_ALWAYS_SHOW = new Set(['display']);
const CSS_INHERITED_PROPS = new Set(['font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align', 'color', 'cursor']);
const CSS_OFFSET_PROPS = new Set(['top', 'right', 'bottom', 'left', 'z-index']);
const CSS_VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const CSS_SKIP_EXTRACT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'TITLE', 'META', 'LINK', 'BASE']);

function elementLabel(el: Element): string {
  let s = el.tagName.toLowerCase();
  if (el.id) s += `#${el.id}`;
  const classes = Array.from(el.classList).slice(0, 2);
  if (classes.length) s += `.${classes.join('.')}`;
  return s;
}

function uniqueSelector(el: Element): string {
  if (el === document.documentElement) return 'html';
  if (el.id) return `#${CSS.escape(el.id)}`;
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let i = 0; cur && i < 4 && cur !== document.documentElement; i++) {
    let seg = cur.tagName.toLowerCase();
    if (cur.id) { parts.unshift(`#${CSS.escape(cur.id)}`); break; }
    const cls = Array.from(cur.classList).slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('');
    if (cls) seg += cls;
    parts.unshift(seg);
    cur = cur.parentElement;
  }
  return parts.join(' > ') || el.tagName.toLowerCase();
}

function sides(cs: CSSStyleDeclaration, prop: 'margin' | 'padding'): string {
  const v = ['top', 'right', 'bottom', 'left']
    .map((side) => parseFloat(cs.getPropertyValue(`${prop}-${side}`)) || 0)
    .map((n) => Math.round(n * 10) / 10);
  if (v.every((n) => n === v[0])) return String(v[0]);
  if (v[0] === v[2] && v[1] === v[3]) return `${v[0]} ${v[1]}`;
  return v.join(' ');
}

const _defaultStyleCache = new Map<string, Map<string, string>>();
function getDefaultStyleMap(tag: string): Map<string, string> {
  let cached = _defaultStyleCache.get(tag);
  if (cached) return cached;
  cached = new Map();
  const host = document.createElement('div');
  host.style.cssText = 'all:initial !important;position:fixed !important;left:-99999px !important;top:-99999px !important;visibility:hidden !important;pointer-events:none !important;width:0 !important;height:0 !important;overflow:hidden !important';
  const dummy = document.createElement(tag);
  const sr = host.attachShadow({ mode: 'closed' });
  sr.append(dummy);
  document.documentElement.append(host);
  const dcs = getComputedStyle(dummy);
  for (const p of CSS_INSPECT_PROPS) cached.set(p, dcs.getPropertyValue(p).trim());
  host.remove();
  _defaultStyleCache.set(tag, cached);
  return cached;
}

interface MatchedCssRule {
  selector: string;
  layer?: string;
  props: [string, string][];
}

function getMatchedCssRules(el: Element): MatchedCssRule[] {
  const out: MatchedCssRule[] = [];
  const walkRules = (rules: CSSRuleList, layer?: string) => {
    for (const r of Array.from(rules)) {
      if (r instanceof CSSStyleRule) {
        try {
          if (el.matches(r.selectorText)) {
            const props: [string, string][] = [];
            for (const p of Array.from(r.style)) {
              const v = r.style.getPropertyValue(p).trim();
              if (v) props.push([p, v]);
            }
            if (props.length) out.push({ selector: r.selectorText, layer, props });
          }
        } catch { /* ignore invalid/unsupported selector */ }
      } else if (typeof CSSMediaRule !== 'undefined' && r instanceof CSSMediaRule) {
        try { if (matchMedia(r.conditionText).matches) walkRules(r.cssRules, layer); } catch { /* ignore */ }
      } else if (typeof CSSSupportsRule !== 'undefined' && r instanceof CSSSupportsRule) {
        try { if (CSS.supports(r.conditionText)) walkRules(r.cssRules, layer); } catch { /* ignore */ }
      } else if (typeof CSSLayerBlockRule !== 'undefined' && r instanceof CSSLayerBlockRule) {
        walkRules(r.cssRules, r.name || layer);
      }
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try { walkRules(sheet.cssRules); } catch { /* cross-origin stylesheet */ }
  }
  const inlineStyle = (el as HTMLElement).style;
  if (inlineStyle?.length) {
    const props: [string, string][] = [];
    for (const p of Array.from(inlineStyle)) props.push([p, inlineStyle.getPropertyValue(p).trim()]);
    if (props.length) out.push({ selector: 'element.style', props });
  }
  return out;
}

function extractDiffProps(
  el: Element,
  cs: CSSStyleDeclaration,
  opts: { includeSize: boolean; isRoot: boolean; parentCs?: CSSStyleDeclaration | null },
): [string, string][] {
  const defaults = getDefaultStyleMap(el.tagName);
  const out: [string, string][] = [];
  for (const prop of CSS_INSPECT_PROPS) {
    const value = cs.getPropertyValue(prop).trim();
    if (!value) continue;
    if (prop === 'width' || prop === 'height') {
      if (!opts.includeSize || value === 'auto' || value === '0px') continue;
    }
    if (prop === 'border') {
      const noWidths = cs.borderTopWidth === '0px' && cs.borderRightWidth === '0px' && cs.borderBottomWidth === '0px' && cs.borderLeftWidth === '0px';
      const noStyles = cs.borderTopStyle === 'none' && cs.borderRightStyle === 'none' && cs.borderBottomStyle === 'none' && cs.borderLeftStyle === 'none';
      if (noWidths || noStyles || /^0px\b/.test(value)) continue;
    }
    if (prop === 'min-width' && (value === 'auto' || value === '0px')) continue;
    if (prop === 'max-width' && value === 'none') continue;
    if (prop === 'transform' && (value === 'none' || value === 'matrix(1, 0, 0, 1, 0, 0)' || value === 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)')) continue;
    if (CSS_OFFSET_PROPS.has(prop)) {
      if (cs.position === 'static' || value === 'auto') continue;
      if (cs.position === 'relative' && prop !== 'z-index' && value === '0px') continue;
    }
    if ((prop === 'flex-direction' || prop === 'flex-wrap' || prop === 'justify-content' || prop === 'align-items') && !cs.display.includes('flex') && !cs.display.includes('grid')) continue;
    if (prop === 'gap' && (value === 'normal' || value === '0px')) continue;
    if ((prop === 'grid-template-columns' || prop === 'grid-template-rows') && (!cs.display.includes('grid') || value === 'none')) continue;
    if (opts.parentCs && CSS_INHERITED_PROPS.has(prop) && opts.parentCs.getPropertyValue(prop).trim() === value) continue;
    if (prop === 'display') {
      if (!opts.isRoot && defaults.get(prop) === value) continue;
    } else if (defaults.get(prop) === value) {
      continue;
    }
    out.push([prop, value]);
  }
  return out;
}

function extractComponentBundle(rootEl: Element, redact: boolean, maxNodes = 60): { htmlCss: string; tailwindHtml: string } {
  const cssBlocks: string[] = [];
  let idx = 0;

  const buildNode = (node: Element, depth: number, mode: 'css' | 'tw', parentCs: CSSStyleDeclaration | null): string => {
    if (CSS_SKIP_EXTRACT_TAGS.has(node.tagName) || PROBE_SKIP_TAGS.has(node.tagName) || isPanelNode(node)) return '';
    const tag = node.tagName.toLowerCase();
    const pad = '  '.repeat(depth);
    const isRoot = depth === 0;
    const cs = getComputedStyle(node);
    const diff = extractDiffProps(node, cs, { includeSize: false, isRoot, parentCs });

    let attrStr = '';
    if (mode === 'css') {
      if (diff.length) {
        const cls = `k-${idx++}`;
        cssBlocks.push(`.${cls} {\n${diff.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}`);
        attrStr = ` class="${cls}"`;
      }
    } else {
      const tw = cssToTailwind(cs, diff, isRoot);
      if (tw) attrStr = ` class="${tw}"`;
    }
    for (const attr of ['href', 'src', 'alt', 'type', 'placeholder']) {
      const v = node.getAttribute(attr);
      if (v) attrStr += ` ${attr}="${(redact ? redactSecrets(v) : v).replace(/"/g, '&quot;')}"`;
    }
    if (CSS_VOID_TAGS.has(tag)) return `${pad}<${tag}${attrStr}>`;

    const innerParts: { text: string; isBlock: boolean }[] = [];
    for (const ch of Array.from(node.childNodes)) {
      if (ch.nodeType === Node.TEXT_NODE) {
        const txt = ch.textContent?.trim();
        if (txt) innerParts.push({ text: redact ? redactSecrets(txt) : txt, isBlock: false });
      } else if (ch instanceof Element && idx < maxNodes) {
        const childStr = buildNode(ch, depth + 1, mode, cs);
        if (childStr) innerParts.push({ text: childStr, isBlock: true });
      }
    }
    if (!innerParts.length) return `${pad}<${tag}${attrStr}></${tag}>`;
    if (innerParts.length === 1 && !innerParts[0].text.includes('\n')) return `${pad}<${tag}${attrStr}>${innerParts[0].text}</${tag}>`;
    const body = innerParts.map((p) => (p.isBlock ? p.text : `${pad}  ${p.text}`)).join('\n');
    return `${pad}<${tag}${attrStr}>\n${body}\n${pad}</${tag}>`;
  };

  const html = buildNode(rootEl, 0, 'css', null);
  idx = 0;
  const tailwindHtml = buildNode(rootEl, 0, 'tw', null);
  return {
    htmlCss: `<!-- Component HTML -->\n${html}\n\n<style>\n${cssBlocks.join('\n')}\n</style>`,
    tailwindHtml,
  };
}

function mountCss(ctx: ToolCtx): () => void {
  let hovered: Element | null = null;
  let pinned: Element | null = null;
  let redactPii = true;
  let activeTab: 'computed' | 'rules' | 'pseudo' | 'vars' = 'computed';

  const box = h('div', { class: 'hl', style: 'display:none' });
  const redBox = h('div', { class: 'hl soft', style: 'display:none;border-color:#FF3D9A;background:rgba(255,61,154,.06)' });
  const bmM = h('div', { class: 'bm-ov bm-m', style: 'display:none' });
  const bmP = h('div', { class: 'bm-ov bm-p', style: 'display:none' });
  const tag = h('div', { class: 'hltag', style: 'display:none' });
  const redSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  redSvg.setAttribute('class', 'mline');
  redSvg.setAttribute('width', '100%');
  redSvg.setAttribute('height', '100%');
  const redTags: HTMLElement[] = [];

  ctx.layer.append(bmM, bmP, box, redBox, tag, redSvg);
  ctx.body.append(h('p', { class: 'muted' }, t('cssEmpty')));

  const inView = (r: DOMRect) =>
    r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;

  function clearRedline(): void {
    clear(redSvg);
    redTags.splice(0).forEach((x) => x.remove());
    redBox.style.display = 'none';
  }

  function drawRedline(aEl: Element, bEl: Element): void {
    clearRedline();
    if (aEl === bEl) return;
    const a = aEl.getBoundingClientRect();
    const b = bEl.getBoundingClientRect();
    if (!inView(a) || !inView(b)) return;
    let drawn = false;
    const addLine = (x1: number, y1: number, x2: number, y2: number, label: string) => {
      drawn = true;
      const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      l.setAttribute('x1', String(x1)); l.setAttribute('y1', String(y1));
      l.setAttribute('x2', String(x2)); l.setAttribute('y2', String(y2));
      l.style.stroke = '#FF3D9A';
      redSvg.append(l);
      const tx = Math.max(4, Math.min(window.innerWidth - 64, (x1 + x2) / 2 + 4));
      const ty = Math.max(4, Math.min(window.innerHeight - 24, (y1 + y2) / 2 - 10));
      const tg = h('div', { class: 'mtag', style: `background:#FF3D9A;left:${tx}px;top:${ty}px` }, label);
      ctx.layer.append(tg);
      redTags.push(tg);
    };
    const midY = Math.max(Math.min(a.bottom, b.bottom), Math.max(a.top, b.top)) === Math.min(a.bottom, b.bottom)
      ? (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2
      : (a.top + a.bottom) / 2;
    if (b.left > a.right) addLine(a.right, midY, b.left, midY, `${Math.round(b.left - a.right)}px`);
    else if (a.left > b.right) addLine(b.right, midY, a.left, midY, `${Math.round(a.left - b.right)}px`);

    const midX = (a.left + a.right) / 2;
    if (b.top > a.bottom) addLine(midX, a.bottom, midX, b.top, `${Math.round(b.top - a.bottom)}px`);
    else if (a.top > b.bottom) addLine(midX, b.bottom, midX, a.top, `${Math.round(a.top - b.bottom)}px`);

    if (drawn) {
      redBox.style.cssText = `display:block;border-color:#FF3D9A;background:rgba(255,61,154,.06);left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px`;
    }
  }

  function place(el: Element): void {
    const r = el.getBoundingClientRect();
    if (!inView(r)) {
      bmM.style.display = 'none';
      bmP.style.display = 'none';
      box.style.display = 'none';
      tag.style.display = 'none';
      return;
    }
    const cs = getComputedStyle(el);
    const mt = parseFloat(cs.marginTop) || 0, mr = parseFloat(cs.marginRight) || 0, mb = parseFloat(cs.marginBottom) || 0, ml = parseFloat(cs.marginLeft) || 0;
    const pt = parseFloat(cs.paddingTop) || 0, pr = parseFloat(cs.paddingRight) || 0, pb = parseFloat(cs.paddingBottom) || 0, pl = parseFloat(cs.paddingLeft) || 0;

    bmM.style.cssText = `display:block;left:${r.left - ml}px;top:${r.top - mt}px;width:${r.width + ml + mr}px;height:${r.height + mt + mb}px`;
    bmP.style.cssText = `display:block;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;border-width:${pt}px ${pr}px ${pb}px ${pl}px`;
    box.style.cssText = `display:block;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
    box.classList.toggle('pinned', el === pinned);
    tag.textContent = `${elementLabel(el)} · ${Math.round(r.width)} × ${Math.round(r.height)}`;
    tag.style.cssText = `display:block;left:${Math.max(4, r.left)}px;top:${r.top > 30 ? r.top - 26 : r.bottom + 6}px`;
  }

  function selectEl(el: Element, pinIt: boolean): void {
    hovered = el;
    if (pinIt) pinned = el;
    render(el);
    place(el);
  }

  function render(el: Element): void {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const chain: Element[] = [];
    for (let cur: Element | null = el; cur && chain.length < 5 && cur !== document.documentElement; ) {
      chain.unshift(cur);
      const root = cur.getRootNode();
      cur = cur.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    }
    if (!chain.length) chain.push(el);

    const diffRows = extractDiffProps(el, cs, { includeSize: true, isRoot: true });

    // WCAG contrast check if element has direct text
    let wcagBadge: HTMLElement | null = null;
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
    if (hasText) {
      const fg = parseCssColor(cs.color);
      if (fg) {
        const bgc = effectiveBgColor(el);
        const ratio = contrastRatio(fg, bgc);
        const isLarge = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && parseInt(cs.fontWeight, 10) >= 700);
        const grade = wcagGrade(ratio, isLarge);
        wcagBadge = badge(`${ratio.toFixed(1)}:1 ${grade}`, grade === 'FAIL' ? 'bad' : grade === 'AA' ? 'warn' : 'ok');
      }
    }

    const tabContent = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });

    const drawTab = () => {
      clear(tabContent);
      if (activeTab === 'computed') {
        const list = h('div', { class: 'plist' }, diffRows.map(([prop, value]) => {
          const valueEl = h('span', { contenteditable: 'true', spellcheck: 'false' }, value);
          valueEl.addEventListener('focus', () => ensurePinned());
          valueEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); valueEl.blur(); } });
          valueEl.addEventListener('blur', () => {
            const next = (valueEl.textContent ?? '').trim();
            if (next && next !== value) (el as HTMLElement).style?.setProperty(prop, next);
            place(el);
          });
          return h('div', { class: 'prow' },
            h('span', { class: 'pk' }, prop),
            h('span', { class: 'pv' }, CSS_COLOR_PROPS.has(prop) ? h('span', { class: 'sw', style: `background:${value}` }) : null, valueEl));
        }));
        tabContent.append(list, h('p', { class: 'note', style: 'margin:0' }, t('cssEditNote')));
      } else if (activeTab === 'rules') {
        const rules = getMatchedCssRules(el);
        if (!rules.length) {
          tabContent.append(h('p', { class: 'muted' }, tr('Нет доступных правил CSSOM.', 'No accessible CSSOM rules.')));
        } else {
          for (const rule of rules.slice(0, 25)) {
            tabContent.append(h('div', { class: 'plist' },
              h('div', { class: 'prow', style: 'background:var(--s3)' },
                h('b', { style: 'font-size:11.5px;word-break:break-all' }, rule.selector),
                rule.layer ? badge(rule.layer, 'info') : null),
              rule.props.slice(0, 15).map(([k, v]) => h('div', { class: 'prow' }, h('span', { class: 'pk' }, k), h('span', { class: 'pv' }, v)))));
          }
        }
      } else if (activeTab === 'pseudo') {
        const pseudos = (['::before', '::after'] as const).map((ps) => [ps, getComputedStyle(el, ps)] as const)
          .filter(([, pcs]) => pcs.content && pcs.content !== 'none' && pcs.content !== 'normal');
        if (!pseudos.length) {
          tabContent.append(h('p', { class: 'muted' }, tr('Псевдоэлементы не заданы.', 'No active pseudo-elements.')));
        } else {
          for (const [ps, pcs] of pseudos) {
            const pRows = ['content', 'display', 'position', 'width', 'height', 'color', 'background-color']
              .map((p) => [p, pcs.getPropertyValue(p).trim()] as const)
              .filter(([, v]) => v && v !== 'none' && v !== 'normal' && v !== 'auto');
            tabContent.append(h('div', { class: 'plist' },
              h('div', { class: 'prow', style: 'background:var(--s3)' }, h('b', null, ps)),
              pRows.map(([k, v]) => h('div', { class: 'prow' }, h('span', { class: 'pk' }, k), h('span', { class: 'pv' }, v)))));
          }
        }
      } else {
        // :root CSS variables live editor
        const vars = new Map<string, string>();
        const rootCs = getComputedStyle(document.documentElement);
        for (const sheet of Array.from(document.styleSheets)) {
          let rules: CSSRuleList;
          try { rules = sheet.cssRules; } catch { continue; }
          for (const rule of Array.from(rules)) {
            if (!(rule instanceof CSSStyleRule) || !/:root|html|body/.test(rule.selectorText)) continue;
            for (const p of Array.from(rule.style)) {
              if (p.startsWith('--') && !vars.has(p)) vars.set(p, rootCs.getPropertyValue(p).trim() || rule.style.getPropertyValue(p).trim());
            }
          }
        }
        for (const p of Array.from(document.documentElement.style)) {
          if (p.startsWith('--')) vars.set(p, rootCs.getPropertyValue(p).trim());
        }
        let vq = '';
        const vSearch = h('input', { class: 'inp', type: 'text', placeholder: tr('Поиск --переменной…', 'Search --var…'), spellcheck: 'false' }) as HTMLInputElement;
        const vList = h('div', { class: 'plist' });
        const drawVars = () => {
          clear(vList);
          const entries = [...vars.entries()].filter(([k, v]) => !vq || k.toLowerCase().includes(vq) || v.toLowerCase().includes(vq)).slice(0, 80);
          if (!entries.length) { vList.append(h('div', { class: 'prow' }, h('span', { class: 'muted' }, tr('Нет доступных переменных.', 'No accessible CSS variables.')))); return; }
          for (const [k, val] of entries) {
            const c = parseCssColor(val);
            const valEl = h('span', { contenteditable: 'true', spellcheck: 'false' }, val);
            valEl.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); valEl.blur(); } });
            valEl.addEventListener('blur', () => {
              const next = (valEl.textContent ?? '').trim();
              if (next && next !== val) {
                document.documentElement.style.setProperty(k, next);
                vars.set(k, next);
              }
            });
            vList.append(h('div', { class: 'prow' },
              h('span', { class: 'pk' }, k),
              h('span', { class: 'pv' }, c ? h('span', { class: 'sw', style: `background:${val}` }) : null, valEl)));
          }
        };
        vSearch.addEventListener('input', () => { vq = vSearch.value.trim().toLowerCase(); drawVars(); });
        drawVars();
        tabContent.append(vSearch, vList);
      }
    };
    drawTab();

    const cssText = () => `${uniqueSelector(el)} {\n${diffRows.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}`;
    const twText = () => cssToTailwind(cs, diffRows);
    const compText = () => extractComponentBundle(el, redactPii).htmlCss;
    const aiText = () => {
      const comp = extractComponentBundle(el, redactPii);
      const rawSnap = comp.tailwindHtml.slice(0, 1200) + (comp.tailwindHtml.length > 1200 ? '\n<!-- truncated -->' : '');
      const out = [
        `### Component: \`${uniqueSelector(el)}\` (${Math.round(r.width)}×${Math.round(r.height)})`,
        wcagBadge ? `- Contrast: ${wcagBadge.textContent}` : '',
        `- Root Tailwind: \`${twText()}\``,
        '```html',
        rawSnap,
        '```',
        '```css',
        cssText(),
        '```',
      ].filter(Boolean).join('\n');
      return redactPii ? redactSecrets(out) : out;
    };
    const pinBtn = h('button', {
      class: pinned === el ? 'badge warn' : 'badge info',
      style: 'border:0;cursor:pointer',
      title: pinned === el ? tr('Нажми, чтобы открепить', 'Click to unpin') : tr('Нажми, чтобы закрепить', 'Click to pin'),
    }, pinned === el ? tr('Закреплён', 'Pinned') : tr('Наведение', 'Hover'));
    const syncPinUi = () => {
      const isPinned = pinned === el;
      pinBtn.className = isPinned ? 'badge warn' : 'badge info';
      pinBtn.textContent = isPinned ? tr('Закреплён', 'Pinned') : tr('Наведение', 'Hover');
      pinBtn.title = isPinned ? tr('Нажми, чтобы открепить', 'Click to unpin') : tr('Нажми, чтобы закрепить', 'Click to pin');
      box.classList.toggle('pinned', isPinned);
    };
    const ensurePinned = () => {
      if (pinned !== el) {
        pinned = el;
        syncPinUi();
      }
    };
    pinBtn.addEventListener('click', () => {
      pinned = pinned === el ? null : el;
      clearRedline();
      syncPinUi();
    });

    const mkCopy = (label: string, getVal: () => string) => {
      const b = button(label, async () => {
        ensurePinned();
        if (await copyText(getVal())) {
          b.replaceChildren(icon('check', 16), t('copied'));
          setTimeout(() => b.replaceChildren(icon('copy', 16), label), 1200);
        }
      }, { icon: 'copy' });
      return b;
    };
    const copyCssBtn = mkCopy(t('copyCss'), cssText);
    const copyTwBtn = mkCopy('→ Tailwind', twText);
    const copyCompBtn = mkCopy(tr('Компонент', 'Component'), compText);
    const copyAiBtn = mkCopy(tr('Для AI', 'For AI'), aiText);
    const copySelBtn = mkCopy(tr('Селектор', 'Selector'), () => uniqueSelector(el));

    clear(ctx.body);
    ctx.body.append(
      h('div', null,
        h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px' },
          h('p', { class: 'lbl', style: 'margin:0' }, t('element')),
          h('span', { style: 'display:inline-flex;align-items:center;gap:6px' }, wcagBadge, pinBtn)),
        h('div', { class: 'crumb' }, chain.map((c, i) => {
          const btn = h('button', { class: c === el ? 'on' : '' }, elementLabel(c));
          btn.addEventListener('click', () => selectEl(c, true));
          return [i ? h('span', null, '›') : null, btn];
        }))),
      h('div', null,
        h('p', { class: 'lbl' }, t('box')),
        h('div', { class: 'bm' }, `margin · ${sides(cs, 'margin')}`,
          h('div', { class: 'p' }, `padding · ${sides(cs, 'padding')}`,
            h('div', { class: 'c' }, `${Math.round(r.width)} × ${Math.round(r.height)}`)))),
      segmented<'computed' | 'rules' | 'pseudo' | 'vars'>([
        ['computed', 'Computed'],
        ['rules', tr('Правила', 'Rules')],
        ['pseudo', '::pseudo'],
        ['vars', 'Vars'],
      ], activeTab, (v) => { ensurePinned(); activeTab = v; drawTab(); }),
      tabContent,
      switchRow(tr('Маскировать секреты (PII)', 'Redact secrets (PII)'), redactPii, (on) => { redactPii = on; }),
      h('div', { class: 'btnrow' }, copyCssBtn, copyTwBtn, copyCompBtn, copyAiBtn, copySelBtn),
      h('p', { class: 'note', style: 'margin:0' }, tr(
        'Клик — закрепить. Стрелки (↑↓←→) двигают по DOM. Наведение при закреплённом — расстояния.',
        'Click to pin. Arrows (↑↓←→) navigate DOM. Hover while pinned shows redline distances.')),
    );
  }

  const onMove = rafThrottle((e: MouseEvent) => {
    if (ctx.isOwn(e.target)) return;
    const el = deepElementFromPoint(e.clientX, e.clientY);
    if (!el || ctx.isOwn(el)) return;
    if (pinned) {
      drawRedline(pinned, el);
      return;
    }
    if (e.altKey && el.parentElement) drawRedline(el, el.parentElement);
    else clearRedline();
    if (el !== hovered) { hovered = el; render(el); }
    place(el);
  });
  const onDocMove = (e: MouseEvent) => {
    if (ctx.isOwn(e.target) || e.composedPath().some((n) => ctx.isOwn(n as EventTarget))) {
      onMove.cancel();
      clearRedline();
      return;
    }
    onMove(e);
  };

  const onClick = (e: MouseEvent) => {
    if (ctx.isOwn(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const el = deepElementFromPoint(e.clientX, e.clientY);
    if (!el || ctx.isOwn(el)) return;
    pinned = pinned === el ? null : el;
    clearRedline();
    hovered = el;
    render(el);
    place(el);
  };

  const onKey = (e: KeyboardEvent) => {
    if (!pinned) return;
    const topTarget = e.composedPath()[0];
    if (topTarget instanceof HTMLElement && (topTarget.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(topTarget.tagName))) return;
    let next: Element | null = null;
    if (e.key === 'ArrowUp') next = pinned.parentElement;
    else if (e.key === 'ArrowDown') next = pinned.firstElementChild;
    else if (e.key === 'ArrowLeft') next = pinned.previousElementSibling;
    else if (e.key === 'ArrowRight') next = pinned.nextElementSibling;
    if (!next || next === document.documentElement) return;
    e.preventDefault();
    e.stopPropagation();
    selectEl(next, true);
  };

  const onScroll = () => {
    clearRedline();
    if (hovered) place(hovered);
  };

  document.addEventListener('mousemove', onDocMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  return () => {
    onMove.cancel();
    document.removeEventListener('mousemove', onDocMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScroll, true);
    clearRedline();
    redSvg.remove();
    redBox.remove();
    bmM.remove();
    bmP.remove();
    box.remove();
    tag.remove();
  };
}
