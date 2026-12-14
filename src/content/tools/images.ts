// Page images: <img>, lazy data-src*, <picture>, <video poster>, <canvas>, Shadow DOM & pseudo CSS backgrounds/masks,
// inline SVG (with <use> symbol resolution & xmlns), favicons, and Performance API format/size enrichment.

type ImgKind = 'img' | 'bg' | 'svg' | 'icon';
interface PageImage { url: string; kind: ImgKind; w: number; h: number; size?: number; fmt?: string; }

function inferImgFormat(url: string): string | undefined {
  if (url.startsWith('data:image/svg')) return 'SVG';
  if (url.startsWith('data:image/png')) return 'PNG';
  if (url.startsWith('data:image/jpeg')) return 'JPG';
  if (url.startsWith('data:image/webp')) return 'WEBP';
  const m = url.match(/\.(avif|webp|png|jpe?g|gif|svg|ico)(\?|$|#)/i);
  return m ? m[1].toUpperCase().replace('JPEG', 'JPG') : undefined;
}

function dataUrlExt(url: string): string {
  const m = url.match(/^data:image\/([a-z0-9+.-]+)/i);
  if (!m) return 'bin';
  const sub = m[1].toLowerCase();
  if (sub.includes('svg')) return 'svg';
  if (sub === 'jpeg') return 'jpg';
  return sub;
}

function serializeSvgClean(svg: SVGElement): string {
  const clone = svg.cloneNode(true) as SVGElement;
  if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  // Inline external <use href="#id"> symbols so exported SVG renders standalone.
  const uses = Array.from(clone.querySelectorAll('use'));
  if (uses.length) {
    const defs = clone.querySelector('defs') ?? document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    let added = false;
    for (const u of uses) {
      const ref = u.getAttribute('href') || u.getAttribute('xlink:href');
      if (!ref || !ref.startsWith('#')) continue;
      const target = document.getElementById(ref.slice(1));
      if (target && !clone.querySelector(`#${CSS.escape(ref.slice(1))}`)) {
        defs.append(target.cloneNode(true));
        added = true;
      }
    }
    if (added && !defs.parentNode) clone.prepend(defs);
  }
  return new XMLSerializer().serializeToString(clone);
}

function collectImages(): PageImage[] {
  const seen = new Map<string, PageImage>();
  const add = (raw: string | null | undefined, kind: ImgKind, w = 0, hh = 0) => {
    if (!raw || raw.startsWith('about:')) return;
    let url: string;
    try { url = new URL(raw, location.href).href; } catch { return; }
    const fmt = inferImgFormat(url);
    const resolvedKind = fmt === 'SVG' && kind === 'img' ? 'svg' : kind;
    const prev = seen.get(url);
    if (!prev) seen.set(url, { url, kind: resolvedKind, w, h: hh, fmt });
    else if (!prev.w && w) { prev.w = w; prev.h = hh; }
  };

  for (const img of Array.from(document.images)) {
    add(img.currentSrc || img.src, 'img', img.naturalWidth, img.naturalHeight);
    for (const attr of ['data-src', 'data-original', 'data-lazy-src']) add(img.getAttribute(attr), 'img');
    for (const ss of [img.srcset, img.getAttribute('data-srcset')]) {
      if (ss) add(ss.split(',').pop()?.trim().split(/\s+/)[0], 'img');
    }
  }
  for (const s of Array.from(document.querySelectorAll<HTMLSourceElement>('picture source[srcset]'))) {
    add(s.srcset.split(',').pop()?.trim().split(/\s+/)[0], 'img');
  }
  for (const v of Array.from(document.querySelectorAll<HTMLVideoElement>('video[poster]'))) {
    add(v.poster, 'img');
  }
  for (const c of Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas')).slice(0, 30)) {
    const r = c.getBoundingClientRect();
    if (r.width >= 32 && r.height >= 32) {
      try { add(c.toDataURL('image/png'), 'img', c.width, c.height); } catch { /* tainted canvas */ }
    }
  }

  const extractUrls = (cssVal: string | null | undefined, kind: ImgKind) => {
    if (!cssVal || cssVal === 'none') return;
    for (const m of cssVal.matchAll(/url\(["']?(.*?)["']?\)/g)) add(m[1], kind);
  };

  walkElements(document.body || document.documentElement, (el) => {
    const cs = getComputedStyle(el);
    extractUrls(cs.backgroundImage, 'bg');
    extractUrls(cs.maskImage || cs.webkitMaskImage, 'bg');
    for (const ps of ['::before', '::after'] as const) {
      const pcs = getComputedStyle(el, ps);
      if (pcs.content && pcs.content !== 'none') extractUrls(pcs.content, 'bg');
      if (pcs.backgroundImage && pcs.backgroundImage !== 'none') extractUrls(pcs.backgroundImage, 'bg');
    }
    if (el instanceof SVGElement && el.tagName.toLowerCase() === 'svg') {
      const r = el.getBoundingClientRect();
      if (r.width >= 8) {
        const xml = serializeSvgClean(el);
        add(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`, 'svg', Math.round(r.width), Math.round(r.height));
      }
    }
  }, 5000);

  for (const l of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"], link[rel="apple-touch-icon"]'))) add(l.href, 'icon');
  for (const l of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="preload"][as="image"]'))) add(l.href, 'img');
  add(document.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content, 'img');
  add(document.querySelector<HTMLMetaElement>('meta[name="twitter:image"]')?.content, 'img');

  // Enrich with Performance API sizes and catch any missed loaded image resources
  for (const r of getPerfResources()) {
    const size = r.transferSize || r.decodedBodySize || 0;
    const item = seen.get(r.name);
    if (item) {
      if (size && !item.size) item.size = size;
    } else if (r.initiatorType === 'img' || /\.(avif|webp|png|jpe?g|gif|svg)(\?|$)/i.test(r.name)) {
      add(r.name, 'img');
      const created = seen.get(r.name);
      if (created && size) created.size = size;
    }
  }

  return [...seen.values()];
}

function mountImages(ctx: ToolCtx): void {
  const images = collectImages();
  let filter: 'all' | ImgKind = 'all';
  const grid = h('div', { class: 'thumbs' });
  const status = h('p', { class: 'note', style: 'margin:0' });

  async function download(urls: string[]): Promise<void> {
    const local = urls.filter((u) => u.startsWith('data:'));
    const remote = urls.filter((u) => !u.startsWith('data:'));
    local.forEach((u, i) => fetch(u).then((r) => r.blob()).then((b) => downloadBlob(b, `image-${i + 1}.${dataUrlExt(u)}`)));
    if (!remote.length) return;
    const ok = await bg<boolean>({ type: 'hasPerm', permissions: ['downloads'] }).catch(() => false);
    if (!ok) {
      bg({ type: 'openPermit', tool: 'images', permissions: ['downloads'] });
      status.textContent = tr('Разреши загрузки в открывшемся окне и нажми ещё раз.', 'Allow downloads in the window that opened, then click again.');
      return;
    }
    await bg({ type: 'download', urls: remote });
    status.textContent = tr(`Скачивается: ${remote.length}`, `Downloading: ${remote.length}`);
  }

  function render(): void {
    clear(grid);
    const list = images.filter((x) => filter === 'all' || x.kind === filter);
    for (const im of list.slice(0, 300)) {
      const metaParts = [im.w ? `${im.w}×${im.h}` : (im.fmt || im.kind.toUpperCase()), im.size ? formatBytes(im.size) : ''].filter(Boolean).join(' · ');
      const thumb = h('div', { class: 'thumb' },
        h('img', { src: im.url, alt: '', loading: 'lazy' }),
        h('div', { class: 'tmeta' }, h('span', null, metaParts),
          h('span', { class: 'tacts' },
            im.kind !== 'svg' ? (() => {
              const wb = h('button', { class: 'wbtn', title: tr('Скачать как WebP', 'Save as WebP'), style: 'font:700 9px var(--mono)' }, 'WP');
              wb.addEventListener('click', () => {
                if (!img.complete || !img.naturalWidth) {
                  status.textContent = tr('Картинка ещё не загружена.', 'Image has not finished loading yet.');
                  return;
                }
                const c = document.createElement('canvas');
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                try {
                  c.getContext('2d')!.drawImage(img, 0, 0);
                  c.toBlob((b) => {
                    if (b) downloadBlob(b, 'image.webp');
                    else status.textContent = tr('Не удалось конвертировать в WebP.', 'WebP conversion failed.');
                  }, 'image/webp', 0.9);
                } catch {
                  status.textContent = tr('CORS-ограничение: скачай оригинал.', 'CORS blocked WebP conversion — download original.');
                }
              });
              return wb;
            })() : null,
            copyButton(() => im.url.startsWith('data:image/svg') ? decodeURIComponent(im.url.split(',')[1]) : im.url, t('copy')),
            (() => { const b = h('button', { class: 'wbtn', title: tr('Скачать', 'Download'), 'aria-label': tr('Скачать', 'Download') }, icon('download', 15)); b.addEventListener('click', () => download([im.url])); return b; })())));
      const img = thumb.querySelector('img')!;
      img.addEventListener('load', () => {
        if (!im.w && img.naturalWidth) {
          im.w = img.naturalWidth; im.h = img.naturalHeight;
          thumb.querySelector('.tmeta span')!.textContent = [`${im.w}×${im.h}`, im.size ? formatBytes(im.size) : ''].filter(Boolean).join(' · ');
        }
      });
      img.addEventListener('click', () => window.open(im.url, '_blank', 'noopener'));
      grid.append(thumb);
    }
    if (!list.length) grid.append(h('p', { class: 'muted' }, tr('Ничего нет.', 'Nothing here.')));
  }

  const mediaLinks: { kind: string; url: string }[] = [];
  for (const v of Array.from(document.querySelectorAll<HTMLMediaElement>('video, audio'))) {
    if (v.currentSrc || v.src) mediaLinks.push({ kind: v.tagName, url: v.currentSrc || v.src });
  }
  for (const a of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    if (/\.pdf(\?|$|#)/i.test(a.href)) mediaLinks.push({ kind: 'PDF', url: a.href });
  }

  const count = (k: ImgKind) => images.filter((x) => x.kind === k).length;
  ctx.body.append(
    segmented<'all' | ImgKind>([
      ['all', `${tr('Все', 'All')} ${images.length}`], ['img', `${tr('Фото', 'Images')} ${count('img')}`],
      ['bg', `${tr('Фоны', 'BG')} ${count('bg')}`], ['svg', `SVG ${count('svg')}`],
    ], filter, (v) => { filter = v; render(); }),
    grid,
    h('div', { class: 'btnrow' }, button(tr('Скачать все', 'Download all'), () => download(images.filter((x) => filter === 'all' || x.kind === filter).map((x) => x.url)), { icon: 'download', primary: true })),
    ...(mediaLinks.length ? [section(`${tr('Видео, аудио и PDF', 'Media & PDF')} · ${mediaLinks.length}`,
      h('div', { class: 'plist' }, mediaLinks.slice(0, 15).map((m) =>
        h('div', { class: 'prow' },
          badge(m.kind, 'info'),
          h('span', { class: 'pk', style: 'flex:1;overflow:hidden;text-overflow:ellipsis' }, m.url.split('/').pop() || m.url),
          copyButton(() => m.url, t('copy'))))))] : []),
    status,
  );
  render();
}
