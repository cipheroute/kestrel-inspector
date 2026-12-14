// Shared local analysis engine: Shadow DOM traversal, CSS Color 4 + Oklab + WCAG math,
// passive Core Web Vitals / Performance API helpers, and safe decoders.

const PROBE_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'LINK', 'META']);

function isPanelNode(n: EventTarget | null): boolean {
  if (!(n instanceof Node)) return false;
  if (n instanceof Element && n.tagName.toLowerCase() === 'inspector-panel') return true;
  let cur: Node | null = n;
  while (cur) {
    if (cur instanceof Element && cur.tagName.toLowerCase() === 'inspector-panel') return true;
    cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null);
  }
  return false;
}

function deepElementFromPoint(x: number, y: number): Element | null {
  let el: Element | null = document.elementFromPoint(x, y);
  while (el && el.shadowRoot) {
    if (isPanelNode(el)) return null;
    const inner = el.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === el) break;
    el = inner;
  }
  return el && !isPanelNode(el) ? el : null;
}

function deepElementsFromPoint(x: number, y: number): Element[] {
  const out: Element[] = [];
  const seen = new Set<Element>();
  const collect = (root: Document | ShadowRoot) => {
    for (const el of root.elementsFromPoint(x, y)) {
      if (isPanelNode(el) || seen.has(el)) continue;
      seen.add(el);
      out.push(el);
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document);
  return out;
}

function walkElements(root: ParentNode, cb: (el: Element) => boolean | void, maxNodes = 12000): void {
  const stack: Node[] = [];
  const pushChildren = (node: ParentNode) => {
    const ch = node.children;
    for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
  };
  pushChildren(root);
  let count = 0;
  while (stack.length && count < maxNodes) {
    const node = stack.pop()!;
    if (!(node instanceof Element)) continue;
    if (PROBE_SKIP_TAGS.has(node.tagName) || node.tagName.toLowerCase() === 'inspector-panel') continue;
    count++;
    if (cb(node) === false) break;
    if (node.shadowRoot) pushChildren(node.shadowRoot);
    if (node.children.length) pushChildren(node);
  }
}

function rafThrottle<T extends (...args: any[]) => void>(fn: T): T & { cancel(): void } {
  let rafId = 0;
  let lastArgs: any[] | null = null;
  const wrapped = ((...args: any[]) => {
    lastArgs = args;
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      const a = lastArgs;
      lastArgs = null;
      if (a) fn(...a);
    });
  }) as T & { cancel(): void };
  wrapped.cancel = () => {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    lastArgs = null;
  };
  return wrapped;
}

// ---------- CSS Color 4, Oklab, OKLCH, WCAG ----------

interface ProbeRGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

let _colorCtxA: CanvasRenderingContext2D | null = null;
let _colorCtxB: CanvasRenderingContext2D | null = null;

function ensureColorProbe(): [CanvasRenderingContext2D, CanvasRenderingContext2D] | null {
  if (_colorCtxA && _colorCtxB) return [_colorCtxA, _colorCtxB];
  try {
    const mk = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      return c.getContext('2d', { willReadFrequently: true })!;
    };
    _colorCtxA = mk();
    _colorCtxB = mk();
    return [_colorCtxA, _colorCtxB];
  } catch {
    return null;
  }
}

function parseCssColor(raw: string): ProbeRGBA | null {
  const s = raw.trim();
  if (!s || s === 'none' || s === 'inherit' || s === 'initial' || s === 'unset' || s === 'currentcolor') return null;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  // Fast path for legacy rgb/rgba
  const m = s.match(/^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*([\d.]+%?))?\s*\)$/i);
  if (m) {
    let a = 1;
    if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: Math.round(+m[1]), g: Math.round(+m[2]), b: Math.round(+m[3]), a: Math.max(0, Math.min(1, a)) };
  }

  // Dual-sentinel canvas probe handles oklch(), oklab(), lab(), lch(), color(display-p3 ...), color-mix(), hex, hsl, named colors.
  const ctxs = ensureColorProbe();
  if (!ctxs) return null;
  const [ca, cb] = ctxs;
  ca.fillStyle = '#010203';
  ca.fillStyle = s;
  const checkA = ca.fillStyle;
  cb.fillStyle = '#fefdfc';
  cb.fillStyle = s;
  const checkB = cb.fillStyle;
  // If invalid color, both fillStyles stayed at their sentinels and differ.
  if (checkA === '#010203' && checkB === '#fefdfc') return null;

  ca.clearRect(0, 0, 1, 1);
  ca.fillRect(0, 0, 1, 1);
  const d = ca.getImageData(0, 0, 1, 1).data;
  return { r: d[0], g: d[1], b: d[2], a: Math.round((d[3] / 255) * 1000) / 1000 };
}

function rgbaToHex(c: ProbeRGBA): string {
  return '#' + [c.r, c.g, c.b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('').toUpperCase();
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function rgbToOklch(r: number, g: number, b: number): [number, number, number] {
  const [L, a, bv] = rgbToOklab(r, g, b);
  const C = Math.hypot(a, bv);
  let H = (Math.atan2(bv, a) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L, C, C < 0.0001 ? 0 : H];
}

function formatOklch(r: number, g: number, b: number): string {
  const [L, C, H] = rgbToOklch(r, g, b);
  return `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)})`;
}

function oklabDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function blendOver(fg: ProbeRGBA, bg: ProbeRGBA): ProbeRGBA {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: Math.round((fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a),
    g: Math.round((fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a),
    b: Math.round((fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a),
    a,
  };
}

function contrastRatio(fg: ProbeRGBA, bg: ProbeRGBA): number {
  const solidFg = fg.a < 1 ? blendOver(fg, bg) : fg;
  const l1 = relativeLuminance(solidFg.r, solidFg.g, solidFg.b);
  const l2 = relativeLuminance(bg.r, bg.g, bg.b);
  const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function wcagGrade(ratio: number, large = false): 'AAA' | 'AA' | 'FAIL' {
  if (large) return ratio >= 4.5 ? 'AAA' : ratio >= 3 ? 'AA' : 'FAIL';
  return ratio >= 7 ? 'AAA' : ratio >= 4.5 ? 'AA' : 'FAIL';
}

function effectiveBgColor(el: Element): ProbeRGBA {
  const layers: ProbeRGBA[] = [];
  let cur: Element | null = el;
  while (cur) {
    const c = parseCssColor(getComputedStyle(cur).backgroundColor);
    if (c && c.a > 0) {
      layers.push(c);
      if (c.a >= 0.999) break;
    }
    const root = cur.getRootNode();
    cur = cur.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  let acc: ProbeRGBA = { r: 255, g: 255, b: 255, a: 1 };
  for (let i = layers.length - 1; i >= 0; i--) acc = blendOver(layers[i], acc);
  return acc;
}

function extractRootColorTokens(): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const add = (name: string, val: string) => {
    const c = parseCssColor(val);
    if (!c || c.a < 0.05) return;
    const hex = rgbaToHex(c);
    const list = map.get(hex) ?? [];
    if (!list.includes(name)) list.push(name);
    map.set(hex, list);
  };
  const rootCs = getComputedStyle(document.documentElement);
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSStyleRule)) continue;
      if (!/:root|html|body/.test(rule.selectorText)) continue;
      for (const prop of Array.from(rule.style)) {
        if (!prop.startsWith('--')) continue;
        const resolved = rootCs.getPropertyValue(prop).trim() || rule.style.getPropertyValue(prop).trim();
        add(prop, resolved);
      }
    }
  }
  for (const prop of Array.from(document.documentElement.style)) {
    if (prop.startsWith('--')) add(prop, rootCs.getPropertyValue(prop).trim());
  }
  return map;
}

// ---------- Performance & Core Web Vitals ----------

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const probeVitals: { lcp: number | null; cls: number; fcp: number | null; clsSources: { node: Element; score: number }[] } = {
  lcp: null,
  cls: 0,
  fcp: null,
  clsSources: [],
};

try {
  for (const entry of performance.getEntriesByType('paint')) {
    if (entry.name === 'first-contentful-paint') probeVitals.fcp = Math.round(entry.startTime);
  }
  if (typeof PerformanceObserver !== 'undefined') {
    new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const last = entries[entries.length - 1];
      if (last) probeVitals.lcp = Math.round(last.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });

    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { hadRecentInput?: boolean; value?: number; sources?: { node?: Node }[] })[]) {
        if (!entry.hadRecentInput && typeof entry.value === 'number') {
          probeVitals.cls += entry.value;
          for (const src of entry.sources ?? []) {
            if (src.node instanceof Element && src.node.isConnected && !isPanelNode(src.node)) {
              const existing = probeVitals.clsSources.find((x) => x.node === src.node);
              if (existing) existing.score = Math.max(existing.score, entry.value);
              else if (probeVitals.clsSources.length < 30) probeVitals.clsSources.push({ node: src.node, score: entry.value });
            }
          }
        }
      }
    }).observe({ type: 'layout-shift', buffered: true });

    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') probeVitals.fcp = Math.round(entry.startTime);
      }
    }).observe({ type: 'paint', buffered: true });
  }
} catch { /* unsupported observer types */ }

function getPerfResources(): PerformanceResourceTiming[] {
  try { return performance.getEntriesByType('resource') as PerformanceResourceTiming[]; } catch { return []; }
}

function getPerfNavigation(): PerformanceNavigationTiming | null {
  try { return (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming) ?? null; } catch { return null; }
}

// ---------- Safe Decoders & JWT ----------

function safeDecodeURI(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function b64UrlDecode(s: string): string {
  let clean = s.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.length % 4;
  if (pad === 2) clean += '==';
  else if (pad === 3) clean += '=';
  const bin = atob(clean);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  exp?: number;
  iat?: number;
  nbf?: number;
  expired?: boolean;
}

function tryParseJwt(raw: string): DecodedJwt | null {
  const s = raw.trim();
  const parts = s.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9\-_]+={0,2}$/.test(p))) return null;
  try {
    const header = JSON.parse(b64UrlDecode(parts[0]));
    const payload = JSON.parse(b64UrlDecode(parts[1]));
    if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') return null;
    const exp = typeof payload.exp === 'number' ? payload.exp : undefined;
    const iat = typeof payload.iat === 'number' ? payload.iat : undefined;
    const nbf = typeof payload.nbf === 'number' ? payload.nbf : undefined;
    const expired = exp !== undefined ? exp * 1000 < Date.now() : undefined;
    return { header, payload, exp, iat, nbf, expired };
  } catch {
    return null;
  }
}

// ---------- CSS -> Tailwind Converter ----------

function cssToTailwind(cs: CSSStyleDeclaration, diffRows: readonly (readonly [string, string])[], isRoot = true): string {
  const cls: string[] = [];
  const pxScale = (px: number): string => {
    if (px === 0) return '0';
    const rem4 = px / 4;
    if (Number.isInteger(rem4) && rem4 >= 0 && rem4 <= 24) return String(rem4);
    return `[${Math.round(px)}px]`;
  };
  const props = new Map(diffRows);
  const disp = cs.display;
  if (disp === 'flex') cls.push('flex');
  else if (disp === 'inline-flex') cls.push('inline-flex');
  else if (disp === 'grid') cls.push('grid');
  else if (disp === 'inline-block') cls.push('inline-block');
  else if (disp === 'none') cls.push('hidden');
  else if (props.has('display') && disp === 'block') cls.push('block');

  const pos = props.get('position');
  if (pos && ['relative', 'absolute', 'fixed', 'sticky'].includes(pos)) cls.push(pos);

  if (disp.includes('flex')) {
    if (cs.flexDirection === 'column') cls.push('flex-col');
    if (cs.flexWrap === 'wrap') cls.push('flex-wrap');
    const jc: Record<string, string> = { center: 'justify-center', 'space-between': 'justify-between', 'flex-end': 'justify-end', 'space-around': 'justify-around' };
    const ai: Record<string, string> = { center: 'items-center', 'flex-start': 'items-start', 'flex-end': 'items-end', baseline: 'items-baseline' };
    if (jc[cs.justifyContent]) cls.push(jc[cs.justifyContent]);
    if (ai[cs.alignItems]) cls.push(ai[cs.alignItems]);
  }
  const gap = parseFloat(cs.gap);
  if (gap > 0) cls.push(`gap-${pxScale(gap)}`);

  const boxSpacing = (prefix: 'p' | 'm', prop: 'padding' | 'margin') => {
    const [t, r, b, l] = ['top', 'right', 'bottom', 'left'].map((s) => Math.round(parseFloat(cs.getPropertyValue(`${prop}-${s}`)) || 0));
    if (t === 0 && r === 0 && b === 0 && l === 0) return;
    if (t === r && r === b && b === l) cls.push(`${prefix}-${pxScale(t)}`);
    else {
      if (t === b && t !== 0) cls.push(`${prefix}y-${pxScale(t)}`);
      else { if (t) cls.push(`${prefix}t-${pxScale(t)}`); if (b) cls.push(`${prefix}b-${pxScale(b)}`); }
      if (l === r && l !== 0) cls.push(`${prefix}x-${pxScale(l)}`);
      else { if (l) cls.push(`${prefix}l-${pxScale(l)}`); if (r) cls.push(`${prefix}r-${pxScale(r)}`); }
    }
  };
  boxSpacing('p', 'padding');
  boxSpacing('m', 'margin');

  if (props.has('font-size')) {
    const fs = Math.round(parseFloat(cs.fontSize));
    const fsMap: Record<number, string> = { 12: 'text-xs', 14: 'text-sm', 16: 'text-base', 18: 'text-lg', 20: 'text-xl', 24: 'text-2xl', 30: 'text-3xl', 36: 'text-4xl' };
    cls.push(fsMap[fs] || `text-[${fs}px]`);
  }
  if (props.has('font-weight')) {
    const fwMap: Record<string, string> = { '300': 'font-light', '400': 'font-normal', '500': 'font-medium', '600': 'font-semibold', '700': 'font-bold', '800': 'font-extrabold' };
    if (fwMap[cs.fontWeight]) cls.push(fwMap[cs.fontWeight]);
  }
  if (props.has('text-align') && ['center', 'right', 'justify'].includes(cs.textAlign)) cls.push(`text-${cs.textAlign}`);
  if (props.has('color')) {
    const c = parseCssColor(cs.color);
    if (c) cls.push(c.a < 0.99 ? `text-[${rgbaToHex(c)}]/${Math.round(c.a * 100)}` : `text-[${rgbaToHex(c)}]`);
  }
  if (props.has('background-color')) {
    const bgc = parseCssColor(cs.backgroundColor);
    if (bgc && bgc.a > 0.02) cls.push(bgc.a < 0.99 ? `bg-[${rgbaToHex(bgc)}]/${Math.round(bgc.a * 100)}` : `bg-[${rgbaToHex(bgc)}]`);
  }
  if (props.has('border-radius')) {
    const br = parseFloat(cs.borderRadius);
    if (br >= 999) cls.push('rounded-full');
    else if (br >= 12) cls.push('rounded-xl');
    else if (br >= 8) cls.push('rounded-lg');
    else if (br >= 6) cls.push('rounded-md');
    else if (br >= 2) cls.push('rounded');
    else if (br > 0) cls.push(`rounded-[${Math.round(br)}px]`);
  }
  if (props.has('box-shadow') && cs.boxShadow !== 'none') cls.push('shadow');
  if (props.has('opacity')) cls.push(`opacity-${Math.round(parseFloat(cs.opacity) * 100)}`);
  if (props.has('overflow') && ['hidden', 'auto', 'scroll'].includes(cs.overflow)) cls.push(`overflow-${cs.overflow}`);
  if (props.has('cursor') && cs.cursor === 'pointer') cls.push('cursor-pointer');
  return cls.join(' ') || (isRoot ? (disp || 'block') : '');
}

// ---------- PII & Secret Redactor ----------

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function redactSecrets(text: string): string {
  if (!text) return text;
  return text
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\b/g, '[REDACTED_JWT]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g, '[REDACTED_EMAIL]')
    .replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits) ? '[REDACTED_CARD]' : m;
    });
}
