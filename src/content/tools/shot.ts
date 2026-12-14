// Screenshots: visible area, selected region, DOM element, or full page (scrolled and stitched),
// with arrows, boxes, blur, numbered steps, text labels, and color swatches.

type ShotTool = 'arrow' | 'rect' | 'blur' | 'step' | 'text';
interface Shape { kind: ShotTool; x1: number; y1: number; x2: number; y2: number; color: string; label?: string; }

const SHOT_COLORS = ['#FF3D3D', '#3DA5FF', '#2ECC71', '#F2B544', '#16171B'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const twoFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))));

async function captureImage(): Promise<HTMLImageElement | null> {
  const res = await bg<{ ok: boolean; url?: string }>({ type: 'capture' }).catch(() => null);
  if (!res?.ok || !res.url) return null;
  const img = new Image();
  img.src = res.url;
  await img.decode();
  return img;
}

function buildSelfContainedHtml(): string {
  // Sync live form values into attributes before cloning
  const liveInputs = Array.from(document.querySelectorAll<HTMLInputElement>('input'));
  const liveTextareas = Array.from(document.querySelectorAll<HTMLTextAreaElement>('textarea'));
  const liveSelects = Array.from(document.querySelectorAll<HTMLSelectElement>('select'));

  const clone = document.documentElement.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('inspector-panel, .kestrel-mockup-img, script, noscript, link[rel="preload"][as="script"]').forEach((el) => el.remove());

  // Strip inline event handlers (on*)
  clone.querySelectorAll('*').forEach((el) => {
    for (const a of Array.from(el.attributes)) {
      if (a.name.toLowerCase().startsWith('on')) el.removeAttribute(a.name);
    }
  });

  // Apply live form values
  const clonedInputs = Array.from(clone.querySelectorAll<HTMLInputElement>('input'));
  liveInputs.forEach((inp, i) => {
    const ci = clonedInputs[i];
    if (!ci) return;
    if (inp.type === 'checkbox' || inp.type === 'radio') {
      if (inp.checked) ci.setAttribute('checked', ''); else ci.removeAttribute('checked');
    } else {
      ci.setAttribute('value', inp.value);
    }
  });
  const clonedTas = Array.from(clone.querySelectorAll<HTMLTextAreaElement>('textarea'));
  liveTextareas.forEach((ta, i) => { if (clonedTas[i]) clonedTas[i].textContent = ta.value; });
  const clonedSels = Array.from(clone.querySelectorAll<HTMLSelectElement>('select'));
  liveSelects.forEach((sel, i) => {
    const cs = clonedSels[i];
    if (!cs) return;
    Array.from(cs.options).forEach((o, j) => { if (sel.options[j]?.selected) o.setAttribute('selected', ''); else o.removeAttribute('selected'); });
  });

  // Collect accessible CSSOM rules into one inline <style>
  const cssChunks: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = Array.from(sheet.cssRules).map((r) => r.cssText).join('\n');
      if (rules) cssChunks.push(rules);
    } catch { /* cross-origin stylesheet stays as absolute <link> */ }
  }

  let head = clone.querySelector('head');
  if (!head) { head = document.createElement('head'); clone.prepend(head); }
  if (!head.querySelector('base')) {
    const baseEl = document.createElement('base');
    baseEl.setAttribute('href', location.href);
    head.prepend(baseEl);
  }
  clone.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]').forEach((lnk) => {
    try {
      const abs = new URL(lnk.getAttribute('href') || '', location.href).href;
      if (new URL(abs).origin === location.origin && cssChunks.length) lnk.remove();
      else lnk.setAttribute('href', abs);
    } catch { /* ignore */ }
  });
  if (cssChunks.length) {
    const st = document.createElement('style');
    st.setAttribute('data-kestrel-snapshot', '1');
    st.textContent = cssChunks.join('\n');
    head.append(st);
  }

  // Convert live <canvas> to PNG <img>
  const liveCanvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('canvas'));
  const clonedCanvases = Array.from(clone.querySelectorAll<HTMLCanvasElement>('canvas'));
  liveCanvases.forEach((cv, i) => {
    const cc = clonedCanvases[i];
    if (!cc || isPanelNode(cv)) return;
    try {
      const im = document.createElement('img');
      im.src = cv.toDataURL('image/png');
      im.style.cssText = cc.style.cssText;
      if (cc.className) im.className = cc.className;
      im.width = cv.width; im.height = cv.height;
      cc.replaceWith(im);
    } catch { /* tainted canvas */ }
  });

  // Inline already-loaded same-origin / CORS-allowed <img> (up to 60 images)
  const liveImgs = Array.from(document.images);
  const clonedImgs = Array.from(clone.querySelectorAll<HTMLImageElement>('img'));
  let inlined = 0;
  liveImgs.forEach((im, i) => {
    const ci = clonedImgs[i];
    if (!ci || isPanelNode(im)) return;
    const src = im.currentSrc || im.src;
    if (src && !src.startsWith('data:')) ci.setAttribute('src', src);
    if (inlined >= 60 || !im.complete || !im.naturalWidth || src.startsWith('data:')) return;
    try {
      const c = document.createElement('canvas');
      const maxDim = 1200;
      const ratio = Math.min(1, maxDim / Math.max(im.naturalWidth, im.naturalHeight));
      c.width = Math.max(1, Math.round(im.naturalWidth * ratio));
      c.height = Math.max(1, Math.round(im.naturalHeight * ratio));
      c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL('image/webp', 0.88);
      if (dataUrl.startsWith('data:image/')) {
        ci.setAttribute('src', dataUrl);
        ci.removeAttribute('srcset');
        inlined++;
      }
    } catch { /* CORS tainted — keeps absolute src */ }
  });

  return '<!doctype html>\n' + new XMLSerializer().serializeToString(clone);
}

function mountShot(ctx: ToolCtx): () => void {
  let base: HTMLCanvasElement | null = null;
  const shapes: Shape[] = [];
  let tool: ShotTool = 'arrow';
  let color = SHOT_COLORS[0];
  let stepCount = 0;
  let textLabel = tr('Заметка', 'Note');
  let padElement = true;
  let addFooter = false;
  let stage: HTMLElement | null = null;
  let view: HTMLCanvasElement | null = null;
  let viewScale = 1;
  let busy = false;
  let pickerCleanup: (() => void) | null = null;
  const status = h('p', { class: 'note', style: 'margin:0' });

  async function grabVisible(): Promise<HTMLCanvasElement | null> {
    ctx.hideUi(true);
    await twoFrames();
    const img = await captureImage();
    ctx.hideUi(false);
    if (!img) return null;
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c;
  }

  async function grabFullPage(): Promise<HTMLCanvasElement | null> {
    const startY = window.scrollY;
    const vh = window.innerHeight;
    const total = Math.min(document.documentElement.scrollHeight, vh * 30);
    const fixed = Array.from(document.querySelectorAll<HTMLElement>('body *')).filter((el) => /fixed|sticky/.test(getComputedStyle(el).position));
    const saved = fixed.map((el) => [el, el.style.getPropertyValue('visibility'), el.style.getPropertyPriority('visibility')] as const);
    let out: HTMLCanvasElement | null = null;
    let scale = 1;
    ctx.hideUi(true);
    try {
      for (let y = 0, i = 0; y < total; y += vh, i++) {
        window.scrollTo(0, y);
        await twoFrames();
        await sleep(i ? 550 : 150);
        const img = await captureImage();
        if (!img) return null;
        if (!out) {
          scale = img.naturalWidth / window.innerWidth;
          out = document.createElement('canvas');
          out.width = img.naturalWidth;
          out.height = Math.min(32000, Math.round(total * scale));
          fixed.forEach((el) => el.style.setProperty('visibility', 'hidden', 'important'));
        }
        out.getContext('2d')!.drawImage(img, 0, Math.round(window.scrollY * scale));
        status.textContent = `${Math.min(100, Math.round(((y + vh) / total) * 100))}%`;
      }
    } finally {
      saved.forEach(([el, v, p]) => el.style.setProperty('visibility', v, p));
      window.scrollTo(0, startY);
      ctx.hideUi(false);
    }
    return out;
  }

  function closeStage(): void {
    pickerCleanup?.();
    pickerCleanup = null;
    stage?.remove();
    stage = null;
    view = null;
  }

  function pickElement(): void {
    closeStage();
    const hl = makeHighlighter(ctx.layer);
    const cap = ctx.addCapture();
    status.textContent = tr('Кликни на любой элемент страницы…', 'Click any element on the page…');
    const stop = () => {
      document.removeEventListener('mousemove', onDocMove, true);
      cap.remove();
      hl.remove();
      pickerCleanup = null;
    };
    const onMove = rafThrottle((e: MouseEvent) => {
      if (ctx.isOwn(e.target)) return;
      cap.style.pointerEvents = 'none';
      const el = deepElementFromPoint(e.clientX, e.clientY);
      cap.style.pointerEvents = '';
      if (el && !ctx.isOwn(el)) hl.show(el); else hl.hide();
    });
    const onDocMove = (e: MouseEvent) => {
      if (ctx.isOwn(e.target)) { onMove.cancel(); hl.hide(); return; }
      onMove(e);
    };
    cap.addEventListener('click', async (e) => {
      cap.style.pointerEvents = 'none';
      const el = deepElementFromPoint(e.clientX, e.clientY);
      cap.style.pointerEvents = '';
      stop();
      if (!el || ctx.isOwn(el)) return;
      const r = el.getBoundingClientRect();
      const pad = padElement ? 16 : 0;
      const full = await grabVisible();
      if (!full) { status.textContent = t('captureFail'); return; }
      const kx = full.width / Math.max(1, window.innerWidth);
      const ky = full.height / Math.max(1, window.innerHeight);
      const sx = Math.max(0, Math.floor((r.left - pad) * kx));
      const sy = Math.max(0, Math.floor((r.top - pad) * ky));
      const sw = Math.min(full.width - sx, Math.ceil((r.width + pad * 2) * kx));
      const sh = Math.min(full.height - sy, Math.ceil((r.height + pad * 2) * ky));
      if (sw < 4 || sh < 4) return;
      const crop = document.createElement('canvas');
      crop.width = sw; crop.height = sh;
      crop.getContext('2d')!.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);
      status.textContent = '';
      openEditor(crop);
    });
    document.addEventListener('mousemove', onDocMove, true);
    pickerCleanup = () => { onMove.cancel(); stop(); };
  }

  function selectRegion(full: HTMLCanvasElement): void {
    const sel = ctx.addCapture();
    sel.className = 'capture shotsel';
    const pic = h('canvas', { class: 'frozen' });
    pic.width = full.width; pic.height = full.height;
    pic.getContext('2d')!.drawImage(full, 0, 0);
    const box = h('div', { class: 'selbox', style: 'display:none' });
    sel.append(pic, box);
    let start: { x: number; y: number } | null = null;
    sel.addEventListener('pointerdown', (e) => { start = { x: e.clientX, y: e.clientY }; sel.setPointerCapture(e.pointerId); });
    sel.addEventListener('pointermove', (e) => {
      if (!start) return;
      const x = Math.min(start.x, e.clientX), y = Math.min(start.y, e.clientY);
      box.style.cssText = `display:block;left:${x}px;top:${y}px;width:${Math.abs(e.clientX - start.x)}px;height:${Math.abs(e.clientY - start.y)}px`;
    });
    sel.addEventListener('pointerup', (e) => {
      if (!start) return;
      const k = full.width / window.innerWidth;
      const x = Math.min(start.x, e.clientX) * k, y = Math.min(start.y, e.clientY) * k;
      const w = Math.abs(e.clientX - start.x) * k, hh = Math.abs(e.clientY - start.y) * k;
      sel.remove();
      if (w < 4 || hh < 4) return;
      const crop = document.createElement('canvas');
      crop.width = w; crop.height = hh;
      crop.getContext('2d')!.drawImage(full, x, y, w, hh, 0, 0, w, hh);
      openEditor(crop);
    });
  }

  function redraw(): void {
    if (!view || !base) return;
    const g = view.getContext('2d')!;
    g.drawImage(base, 0, 0);
    for (const s of shapes) drawShape(g, s);
  }

  function drawShape(g: CanvasRenderingContext2D, s: Shape): void {
    const lw = Math.max(3, base!.width / 400);
    g.strokeStyle = s.color;
    g.fillStyle = s.color;
    g.lineWidth = lw;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    if (s.kind === 'rect') {
      g.strokeRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1));
    } else if (s.kind === 'arrow') {
      const a = Math.atan2(s.y2 - s.y1, s.x2 - s.x1), head = lw * 5;
      g.beginPath(); g.moveTo(s.x1, s.y1); g.lineTo(s.x2, s.y2); g.stroke();
      g.beginPath(); g.moveTo(s.x2, s.y2);
      g.lineTo(s.x2 - head * Math.cos(a - 0.45), s.y2 - head * Math.sin(a - 0.45));
      g.lineTo(s.x2 - head * Math.cos(a + 0.45), s.y2 - head * Math.sin(a + 0.45));
      g.closePath(); g.fill();
    } else if (s.kind === 'step') {
      const rad = Math.max(14, lw * 4.5);
      g.beginPath(); g.arc(s.x2, s.y2, rad, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff';
      g.font = `700 ${Math.round(rad * 1.1)}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(s.label || '1', s.x2, s.y2 + 1);
    } else if (s.kind === 'text') {
      const fs = Math.max(16, Math.round(lw * 5));
      g.font = `700 ${fs}px system-ui, sans-serif`;
      const txt = s.label || '';
      const w = g.measureText(txt).width + 16;
      g.fillStyle = s.color;
      g.beginPath();
      g.roundRect(s.x2, s.y2 - fs, w, fs + 12, 6);
      g.fill();
      g.fillStyle = '#fff';
      g.textAlign = 'left';
      g.textBaseline = 'middle';
      g.fillText(txt, s.x2 + 8, s.y2 - fs / 2 + 6);
    } else {
      const x = Math.min(s.x1, s.x2), y = Math.min(s.y1, s.y2), w = Math.abs(s.x2 - s.x1), hh = Math.abs(s.y2 - s.y1);
      if (w < 2 || hh < 2) return;
      const k = Math.max(8, Math.round(base!.width / 120));
      const tmp = document.createElement('canvas');
      tmp.width = Math.max(1, Math.round(w / k)); tmp.height = Math.max(1, Math.round(hh / k));
      tmp.getContext('2d')!.drawImage(base!, x, y, w, hh, 0, 0, tmp.width, tmp.height);
      g.imageSmoothingEnabled = false;
      g.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, hh);
      g.imageSmoothingEnabled = true;
    }
  }

  function openEditor(canvas: HTMLCanvasElement): void {
    closeStage();
    base = canvas;
    shapes.length = 0;
    stepCount = 0;
    stage = ctx.addCapture();
    stage.className = 'stage shotstage';
    view = h('canvas', { class: 'shotview' });
    view.width = canvas.width; view.height = canvas.height;
    const wrap = h('div', { class: 'shotwrap' }, view);
    stage.append(wrap);
    const panelSpace = 56 + 360 + 12 * 4;
    viewScale = Math.min(1, (window.innerWidth - panelSpace - 48) / canvas.width, (window.innerHeight - 48) / canvas.height);
    view.style.width = `${canvas.width * viewScale}px`;
    view.style.height = `${canvas.height * viewScale}px`;
    wrap.style.marginRight = `${panelSpace}px`;
    redraw();

    let cur: Shape | null = null;
    const pos = (e: PointerEvent) => { const r = view!.getBoundingClientRect(); return { x: (e.clientX - r.left) / viewScale, y: (e.clientY - r.top) / viewScale }; };
    view.addEventListener('pointerdown', (e) => {
      const p = pos(e);
      const label = tool === 'step' ? String(++stepCount) : tool === 'text' ? textLabel : undefined;
      cur = { kind: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y, color, label };
      shapes.push(cur);
      try { view!.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
      redraw();
    });
    view.addEventListener('pointermove', (e) => { if (!cur) return; const p = pos(e); cur.x2 = p.x; cur.y2 = p.y; redraw(); });
    view.addEventListener('pointerup', () => { cur = null; });
    stage.addEventListener('click', (e) => { if (e.target === stage) closeStage(); });
    renderBody();
  }

  async function take(kind: 'visible' | 'region' | 'full'): Promise<void> {
    if (busy) return;
    busy = true;
    closeStage();
    status.textContent = tr('Снимаю…', 'Capturing…');
    const c = kind === 'full' ? await grabFullPage() : await grabVisible();
    busy = false;
    status.textContent = c ? '' : t('captureFail');
    if (!c) return;
    if (kind === 'region') selectRegion(c); else openEditor(c);
  }

  function fileName(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${location.hostname}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
  }

  function exportCanvas(): HTMLCanvasElement {
    if (!addFooter || !view) return view!;
    const fh = 36;
    const out = document.createElement('canvas');
    out.width = view.width;
    out.height = view.height + fh;
    const g = out.getContext('2d')!;
    g.drawImage(view, 0, 0);
    g.fillStyle = '#18191d';
    g.fillRect(0, view.height, out.width, fh);
    g.fillStyle = '#d8d9de';
    g.font = '500 13px ui-monospace, Consolas, monospace';
    g.textBaseline = 'middle';
    const meta = `${location.hostname}${location.pathname.slice(0, 40)}  ·  ${window.innerWidth}×${window.innerHeight}  ·  ${new Date().toLocaleTimeString()}`;
    g.fillText(meta, 12, view.height + fh / 2, out.width - 24);
    return out;
  }

  function renderBody(): void {
    clear(ctx.body);
    ctx.body.append(
      section(tr('Снять', 'Capture'), h('div', { class: 'btnrow' },
        button(tr('Видимое', 'Visible'), () => take('visible'), { icon: 'camera' }),
        button(tr('Область', 'Region'), () => take('region'), { icon: 'crop' }),
        button(tr('Элемент', 'Element'), () => pickElement(), { icon: 'inspect' }),
        button(tr('Всю страницу', 'Full page'), () => take('full'), { icon: 'scroll' }),
        button(tr('HTML-файл', 'Save HTML'), () => {
          const htmlOut = buildSelfContainedHtml();
          downloadBlob(new Blob([htmlOut], { type: 'text/html;charset=utf-8' }), `${location.hostname}-snapshot.html`);
          status.textContent = `${tr('HTML сохранён', 'HTML saved')} · ${formatBytes(htmlOut.length)}`;
        }, { icon: 'download' }))),
      switchRow(tr('Отступ 16px вокруг элемента', '16px padding around element'), padElement, (on) => { padElement = on; }),
    );
    if (view && base) {
      const textInp = h('input', { class: 'inp', type: 'text', value: textLabel, placeholder: tr('Текст подписи…', 'Label text…') }) as HTMLInputElement;
      textInp.addEventListener('input', () => { textLabel = textInp.value; });
      ctx.body.append(
        section(tr('Пометки', 'Markup'),
          segmented<ShotTool>([
            ['arrow', tr('Стрелка', 'Arrow')],
            ['rect', tr('Рамка', 'Box')],
            ['blur', tr('Размытие', 'Blur')],
            ['step', tr('Шаг', 'Step')],
            ['text', tr('Текст', 'Text')],
          ], tool, (v) => { tool = v; renderBody(); }),
          tool === 'text' ? textInp : null,
          h('div', { class: 'cswrow', style: 'margin-top:8px' }, SHOT_COLORS.map((c) => {
            const b = h('button', { class: c === color ? 'csw on' : 'csw', style: `background:${c}`, 'aria-label': c });
            b.addEventListener('click', () => { color = c; renderBody(); });
            return b;
          })),
          h('div', { class: 'btnrow', style: 'margin-top:8px' }, button(tr('Отменить', 'Undo'), () => {
            const popped = shapes.pop();
            if (popped?.kind === 'step') stepCount = Math.max(0, stepCount - 1);
            redraw();
          }, { icon: 'undo' }))),
        section(tr('Готово', 'Done'),
          switchRow(tr('Подпись URL и размер', 'Context footer (URL & size)'), addFooter, (on) => { addFooter = on; }),
          h('div', { class: 'btnrow', style: 'margin-top:8px' },
            button(tr('Скачать PNG', 'Save PNG'), () => exportCanvas().toBlob((b) => b && downloadBlob(b, fileName()), 'image/png'), { icon: 'download', primary: true }),
            button(tr('Копировать', 'Copy'), () => exportCanvas().toBlob(async (b) => {
              if (!b) return;
              try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); status.textContent = t('copied'); }
              catch { status.textContent = tr('Браузер не дал скопировать картинку — сохрани файлом.', 'The browser blocked copying — save as a file.'); }
            }, 'image/png'), { icon: 'copy' }))),
      );
    }
    ctx.body.append(status);
  }

  renderBody();
  return () => closeStage();
}
