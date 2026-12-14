// Site Audit: SEO + Core Web Vitals + Accessibility (a11y) + Security & 3rd-party domains. 100% local.

function metaContent(selector: string): string {
  return document.querySelector<HTMLMetaElement>(selector)?.content?.trim() ?? '';
}

function safeUrl(raw: string): string | null {
  try { return new URL(raw, location.href).href; } catch { return null; }
}

function mountSeo(ctx: ToolCtx): () => void {
  type AuditTab = 'seo' | 'vitals' | 'a11y' | 'tech';
  let tab: AuditTab = 'seo';
  let showCls = false;
  let clsBoxes: HTMLElement[] = [];
  let clsObs: PerformanceObserver | null = null;
  const bodyBox = h('div', { style: 'display:flex;flex-direction:column;gap:14px' });

  function clearCls(): void {
    clsBoxes.forEach((b) => b.remove());
    clsBoxes = [];
  }

  function drawCls(): void {
    clearCls();
    if (!showCls) return;
    for (const s of probeVitals.clsSources) {
      if (!s.node.isConnected) continue;
      const r = s.node.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const b = h('div', { class: 'clsbox', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` },
        h('span', null, `CLS +${s.score.toFixed(3)}`));
      ctx.layer.append(b);
      clsBoxes.push(b);
    }
  }

  try {
    if (typeof PerformanceObserver !== 'undefined') {
      clsObs = new PerformanceObserver(() => { if (showCls) drawCls(); });
      clsObs.observe({ type: 'layout-shift', buffered: false });
    }
  } catch { /* ignore */ }

  const status = (ok: boolean, warn = false) => h('span', { class: ok ? 'dot ok' : warn ? 'dot warn' : 'dot bad' });
  const row = (k: string, v: string, ok: boolean, hint = '') =>
    h('div', { class: 'seorow' }, status(ok, !v),
      h('div', { class: 'fmeta' }, h('b', { style: 'font-weight:500' }, k),
        h('span', { style: 'word-break:break-word' }, v || tr('нет', 'missing')),
        hint ? h('span', null, hint) : null));

  function renderSeo(): void {
    const title = document.title.trim();
    const desc = metaContent('meta[name="description" i]');
    const og = (p: string) => metaContent(`meta[property="og:${p}"], meta[name="og:${p}"]`);
    const tw = (p: string) => metaContent(`meta[name="twitter:${p}"], meta[property="twitter:${p}"]`);
    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '';
    const canonicalMismatch = canonical && canonical.replace(/\/$/, '') !== (location.origin + location.pathname).replace(/\/$/, '');
    const robots = metaContent('meta[name="robots" i]');
    const viewport = metaContent('meta[name="viewport" i]');
    const lang = document.documentElement.lang;
    const hreflangs = document.querySelectorAll('link[rel="alternate"][hreflang]').length;

    const pTitle = og('title') || tw('title') || title;
    const pDesc = og('description') || tw('description') || desc;
    const pImageRaw = og('image') || tw('image');
    const pImageUrl = pImageRaw ? safeUrl(pImageRaw) : null;

    const card = h('div', { class: 'preview' },
      pImageUrl ? h('img', { src: pImageUrl, alt: '' }) : h('div', { class: 'noimg' }, pImageRaw ? tr('Битый URL og:image', 'Invalid og:image URL') : tr('Нет картинки og:image', 'No og:image')),
      h('div', { class: 'pv-body' },
        h('span', { class: 'pv-host' }, location.hostname),
        h('b', null, pTitle || tr('Без заголовка', 'No title')),
        pDesc ? h('span', null, pDesc) : null));

    // JSON-LD parser
    const ldScripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    const ldTypes: string[] = [];
    let ldErrors = 0;
    for (const s of ldScripts) {
      try {
        const parsed = JSON.parse(s.textContent || '');
        const items = Array.isArray(parsed) ? parsed : parsed['@graph'] ? parsed['@graph'] : [parsed];
        for (const it of items) {
          if (it?.['@type']) ldTypes.push(Array.isArray(it['@type']) ? it['@type'].join('/') : String(it['@type']));
        }
      } catch { ldErrors++; }
    }

    // Headings + hierarchy check
    const headings = Array.from(document.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    const counts = [1, 2, 3, 4, 5, 6].map((n) => headings.filter((x) => x.tagName === `H${n}`).length);
    let skipped = 0;
    let prevLvl = 0;
    const hItems = headings.slice(0, 60).map((x) => {
      const level = +x.tagName[1];
      const isSkip = prevLvl > 0 && level > prevLvl + 1;
      if (isSkip) skipped++;
      prevLvl = level;
      const item = h('button', { class: 'oitem', style: `padding-left:${(level - 1) * 12 + 8}px` },
        h('span', { class: 'pk' }, x.tagName),
        isSkip ? badge(tr('пропуск', 'skip'), 'warn') : null,
        h('span', { class: 'otxt' }, (x.textContent ?? '').trim().slice(0, 80) || '—'));
      item.addEventListener('click', () => x.scrollIntoView({ behavior: 'smooth', block: 'center' }));
      return item;
    });

    bodyBox.append(
      section(tr('Превью ссылки', 'Link preview'), card),
      section(tr('Основное', 'Basics'),
        row('title', title, title.length >= 10 && title.length <= 65, `${title.length} ${tr('симв., лучше 10–65', 'chars, best 10–65')}`),
        row('description', desc, desc.length >= 50 && desc.length <= 160, desc ? `${desc.length} ${tr('симв., лучше 50–160', 'chars, best 50–160')}` : ''),
        row('canonical', canonical, !!canonical && !canonicalMismatch, canonicalMismatch ? tr('отличается от текущего URL', 'differs from current URL') : ''),
        row('robots', robots || tr('не задан (индексируется)', 'not set (indexed)'), !/noindex/i.test(robots)),
        row('lang / viewport', `${lang || '—'} · ${viewport ? 'viewport OK' : tr('нет viewport', 'no viewport')}`, !!lang && !!viewport),
        row('JSON-LD / hreflang', `${ldTypes.length ? ldTypes.join(', ') : tr('нет', 'none')}${ldErrors ? ` (${ldErrors} err)` : ''} · hreflang: ${hreflangs}`, ldErrors === 0)),
      section(tr('Заголовки', 'Headings'),
        h('div', { class: 'kv' }, h('span', null, 'H1 · H2 · H3 · H4 · H5 · H6'), h('b', null, counts.join(' · '))),
        counts[0] !== 1 || skipped > 0
          ? h('p', { class: 'note' }, [
              counts[0] === 0 ? tr('Нет H1.', 'No H1.') : counts[0] > 1 ? tr('H1 больше одного.', 'Multiple H1.') : '',
              skipped > 0 ? tr(`Пропуски уровней: ${skipped}.`, `Skipped levels: ${skipped}.`) : '',
            ].filter(Boolean).join(' '))
          : null,
        h('div', { class: 'outline' }, hItems)),
    );
  }

  function renderVitals(): void {
    const nav = getPerfNavigation();
    const res = getPerfResources();
    const ttfb = nav ? Math.max(0, Math.round(nav.responseStart - nav.requestStart)) : null;
    const dcl = nav ? Math.max(0, Math.round(nav.domContentLoadedEventEnd - nav.startTime)) : null;
    const load = nav && nav.loadEventEnd > 0 ? Math.max(0, Math.round(nav.loadEventEnd - nav.startTime)) : null;

    const metric = (name: string, val: string, tone: 'ok' | 'warn' | 'bad' | 'info') =>
      h('div', { class: 'kv' }, h('span', null, name), h('span', { style: 'display:flex;align-items:center;gap:6px' }, badge(val, tone)));

    const fcp = probeVitals.fcp;
    const lcp = probeVitals.lcp;
    const cls = Math.round(probeVitals.cls * 1000) / 1000;

    const byType = new Map<string, { count: number; bytes: number }>();
    for (const r of res) {
      const k = r.initiatorType || 'other';
      const cur = byType.get(k) ?? { count: 0, bytes: 0 };
      cur.count++;
      cur.bytes += r.transferSize || r.decodedBodySize || 0;
      byType.set(k, cur);
    }

    const heaviest = [...res]
      .map((r) => ({ name: r.name.split('/').pop()?.split('?')[0] || r.name, bytes: r.transferSize || r.decodedBodySize || 0 }))
      .filter((x) => x.bytes > 0)
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 5);

    const blockingScripts = Array.from(document.head?.querySelectorAll('script[src]') ?? [])
      .filter((s) => !s.hasAttribute('async') && !s.hasAttribute('defer') && s.getAttribute('type') !== 'module').length;

    const oversizedImgs = Array.from(document.images).filter((im) => {
      const r = im.getBoundingClientRect();
      return r.width > 0 && im.naturalWidth > r.width * 2 && im.naturalWidth > 200;
    }).length;

    bodyBox.append(
      section('Core Web Vitals',
        h('div', { style: 'display:flex;flex-direction:column;gap:6px' },
          metric('TTFB', ttfb != null ? `${ttfb} ms` : '—', ttfb == null ? 'info' : ttfb <= 800 ? 'ok' : ttfb <= 1800 ? 'warn' : 'bad'),
          metric('FCP', fcp != null ? `${fcp} ms` : '—', fcp == null ? 'info' : fcp <= 1800 ? 'ok' : fcp <= 3000 ? 'warn' : 'bad'),
          metric('LCP', lcp != null ? `${lcp} ms` : '—', lcp == null ? 'info' : lcp <= 2500 ? 'ok' : lcp <= 4000 ? 'warn' : 'bad'),
          metric('CLS', String(cls), cls <= 0.1 ? 'ok' : cls <= 0.25 ? 'warn' : 'bad'),
          metric('DOMContentLoaded / Load', `${dcl ?? '—'} ms · ${load ?? '—'} ms`, 'info'))),
      section(tr('Ресурсы по типам', 'Resources by type'),
        h('div', { class: 'plist' }, [...byType.entries()].sort((a, b) => b[1].bytes - a[1].bytes).map(([k, v]) =>
          h('div', { class: 'prow' }, h('span', { class: 'pk' }, `${k} (${v.count})`), h('b', null, formatBytes(v.bytes)))))),
      ...(heaviest.length ? [section(tr('Топ-5 тяжёлых файлов', 'Top 5 heaviest assets'),
        h('div', { class: 'plist' }, heaviest.map((x) =>
          h('div', { class: 'prow' }, h('span', { class: 'pk', style: 'overflow:hidden;text-overflow:ellipsis;max-width:200px' }, x.name), h('b', null, formatBytes(x.bytes))))))] : []),
      section(tr('Узкие места', 'Bottlenecks'),
        h('div', { class: 'kv' }, h('span', null, tr('Блокирующие <script> в <head>', 'Render-blocking <head> scripts')), badge(String(blockingScripts), blockingScripts ? 'warn' : 'ok')),
        h('div', { class: 'kv', style: 'margin-top:6px' }, h('span', null, tr('Переразмеренные картинки (>2×)', 'Oversized images (>2×)')), badge(String(oversizedImgs), oversizedImgs ? 'warn' : 'ok'))),
      section(`${tr('Сдвиги макета (CLS)', 'Layout shift sources')} · ${probeVitals.clsSources.length}`,
        switchRow(tr('Подсветить сдвиги (CLS)', 'Highlight CLS shifts'), showCls, (on) => { showCls = on; drawCls(); }),
        probeVitals.clsSources.length
          ? h('div', { class: 'outline' }, probeVitals.clsSources.map((s) => {
              const item = h('button', { class: 'oitem' }, badge(`+${s.score.toFixed(3)}`, 'bad'), elementLabel(s.node));
              item.addEventListener('click', () => s.node.scrollIntoView({ behavior: 'smooth', block: 'center' }));
              return item;
            }))
          : h('p', { class: 'muted' }, tr('Сдвигов элементов пока не зафиксировано.', 'No layout shift elements recorded yet.'))),
    );
  }

  function renderA11y(): void {
    const imgs = Array.from(document.images);
    const noAlt = imgs.filter((i) => !i.hasAttribute('alt')).length;
    let emptyControls = 0;
    let unlabeledInputs = 0;
    let badTabIndex = 0;
    const ids = new Map<string, number>();
    const lowContrast: { el: Element; ratio: number; label: string }[] = [];

    walkElements(document.body || document.documentElement, (el) => {
      if (el.id) ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
      const ti = el.getAttribute('tabindex');
      if (ti && Number(ti) > 0) badTabIndex++;

      const tag = el.tagName;
      if (tag === 'BUTTON' || (tag === 'A' && el.hasAttribute('href'))) {
        const hasName = !!(el.textContent?.trim() || el.getAttribute('aria-label')?.trim() || el.getAttribute('title')?.trim() || el.querySelector('img[alt]:not([alt=""])'));
        if (!hasName) emptyControls++;
      }
      if ((tag === 'INPUT' && (el as HTMLInputElement).type !== 'hidden') || tag === 'SELECT' || tag === 'TEXTAREA') {
        const id = el.id;
        const hasLabel = !!(el.getAttribute('aria-label')?.trim() || el.closest('label') || (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)));
        if (!hasLabel) unlabeledInputs++;
      }

      if (lowContrast.length < 25) {
        const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
        if (hasText) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            const cs = getComputedStyle(el);
            if (cs.visibility !== 'hidden' && cs.display !== 'none') {
              const fg = parseCssColor(cs.color);
              if (fg) {
                const bgc = effectiveBgColor(el);
                const ratio = contrastRatio(fg, bgc);
                const isLarge = parseFloat(cs.fontSize) >= 24 || (parseFloat(cs.fontSize) >= 18.66 && parseInt(cs.fontWeight, 10) >= 700);
                if (ratio < (isLarge ? 3 : 4.5)) {
                  lowContrast.push({ el, ratio, label: `${tag.toLowerCase()}: "${el.textContent!.trim().slice(0, 26)}"` });
                }
              }
            }
          }
        }
      }
    }, 4000);

    const dupIds = [...ids.values()].filter((c) => c > 1).length;

    bodyBox.append(
      section(tr('Проверки доступности', 'Accessibility checks'),
        row(tr('Картинки без alt', 'Images missing alt'), `${noAlt} / ${imgs.length}`, noAlt === 0),
        row(tr('Кнопки/ссылки без имени', 'Empty buttons/links'), String(emptyControls), emptyControls === 0),
        row(tr('Поля ввода без label', 'Unlabeled form inputs'), String(unlabeledInputs), unlabeledInputs === 0),
        row(tr('Дубликаты id / tabindex>0', 'Duplicate ids / tabindex>0'), `${dupIds} · ${badTabIndex}`, dupIds === 0 && badTabIndex === 0)),
      section(`${tr('Низкий контраст текста (AA)', 'Low text contrast (AA)')} · ${lowContrast.length}`,
        lowContrast.length
          ? h('div', { class: 'outline' }, lowContrast.map((item) => {
              const b = h('button', { class: 'oitem' }, badge(`${item.ratio.toFixed(1)}:1`, 'bad'), item.label);
              b.addEventListener('click', () => item.el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
              return b;
            }))
          : h('p', { class: 'muted' }, tr('Проблем с контрастом не найдено.', 'No contrast issues detected.'))),
    );
  }

  function renderTech(): void {
    const isHttps = location.protocol === 'https:';
    const res = getPerfResources();
    const mixed = isHttps ? res.filter((r) => r.name.startsWith('http://')).length : 0;
    const unsafeBlank = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'))
      .filter((a) => !/\bnoopener\b/i.test(a.rel)).length;
    const hasCspMeta = !!document.querySelector('meta[http-equiv="Content-Security-Policy" i]');

    const domains = new Map<string, { count: number; bytes: number }>();
    for (const r of res) {
      try {
        const host = new URL(r.name).hostname;
        if (!host || host === location.hostname) continue;
        const cur = domains.get(host) ?? { count: 0, bytes: 0 };
        cur.count++;
        cur.bytes += r.transferSize || 0;
        domains.set(host, cur);
      } catch { /* ignore */ }
    }

    bodyBox.append(
      section(tr('Безопасность страницы', 'Page security'),
        row('HTTPS', location.protocol, isHttps),
        row('Mixed Content', String(mixed), mixed === 0),
        row('target="_blank" без noopener', String(unsafeBlank), unsafeBlank === 0),
        row('CSP <meta>', hasCspMeta ? tr('есть', 'present') : tr('в HTTP-заголовках или нет', 'HTTP headers or none'), true)),
      section(`${tr('Сторонние домены', 'Third-party domains')} · ${domains.size}`,
        domains.size
          ? h('div', { class: 'plist' }, [...domains.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 20).map(([host, v]) =>
              h('div', { class: 'prow' }, h('span', { class: 'pk' }, host), h('b', null, `${v.count}× · ${formatBytes(v.bytes)}`))))
          : h('p', { class: 'muted' }, tr('Сторонних запросов нет.', 'No third-party requests.'))),
    );
  }

  function render(): void {
    clear(bodyBox);
    if (tab === 'seo') renderSeo();
    else if (tab === 'vitals') renderVitals();
    else if (tab === 'a11y') renderA11y();
    else renderTech();
  }

  function buildAiFixReport(): string {
    const title = document.title.trim();
    const desc = metaContent('meta[name="description" i]');
    const noAlt = Array.from(document.images).filter((i) => !i.hasAttribute('alt')).length;
    const h1Count = document.querySelectorAll('h1').length;
    const mixed = location.protocol === 'https:' ? getPerfResources().filter((r) => r.name.startsWith('http://')).length : 0;
    return [
      `# Site Audit Fix-List: ${location.href}`,
      `- Title (${title.length} chars): ${title || 'MISSING'}`,
      `- Description (${desc.length} chars): ${desc ? 'OK' : 'MISSING'}`,
      `- H1 count: ${h1Count} (expected 1)`,
      `- Core Web Vitals: FCP=${probeVitals.fcp ?? '—'}ms, LCP=${probeVitals.lcp ?? '—'}ms, CLS=${probeVitals.cls.toFixed(3)} (${probeVitals.clsSources.length} shifted elements)`,
      `- Images without alt: ${noAlt}`,
      `- Mixed content: ${mixed}`,
    ].join('\n');
  }

  const aiBtn = button(tr('Отчёт для AI', 'Copy AI Fix-List'), async () => {
    if (await copyText(redactSecrets(buildAiFixReport()))) {
      aiBtn.replaceChildren(icon('check', 16), t('copied'));
      setTimeout(() => aiBtn.replaceChildren(icon('sparkles', 16), tr('Отчёт для AI', 'Copy AI Fix-List')), 1200);
    }
  }, { icon: 'sparkles' });

  ctx.body.append(
    segmented<AuditTab>([['seo', 'SEO'], ['vitals', 'Vitals'], ['a11y', 'a11y'], ['tech', tr('Сеть', 'Tech')]], tab, (v) => { tab = v; render(); }),
    bodyBox,
    h('div', { class: 'btnrow' }, aiBtn),
  );
  render();
  return () => {
    clsObs?.disconnect();
    clearCls();
  };
}
