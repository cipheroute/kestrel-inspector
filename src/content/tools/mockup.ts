// Pixel-Perfect Mockup Overlay: drop any local PNG/WebP/SVG from Figma over the page,
// adjust opacity, scale, X/Y offset, lock click-through, and toggle difference blend mode.

function mountMockup(ctx: ToolCtx): () => void {
  let objUrl: string | null = null;
  let imgEl: HTMLImageElement | null = null;
  let opacity = 50;
  let scale = 100;
  let offX = 0;
  let offY = 0;
  let diff = false;
  let locked = false;
  let xInp: HTMLInputElement | null = null;
  let yInp: HTMLInputElement | null = null;

  const controlsBox = h('div', { style: 'display:flex;flex-direction:column;gap:12px' });

  function syncStyle(): void {
    if (!imgEl) return;
    // Inline styles required because imgEl lives on document.documentElement (outside panel Shadow DOM)
    // so mix-blend-mode: difference blends directly against the real page pixels.
    imgEl.style.cssText = `position:fixed!important;left:0!important;top:0!important;z-index:2147483646!important;transform-origin:0 0!important;max-width:none!important;user-select:none!important;margin:0!important;padding:0!important;border:0!important;opacity:${opacity / 100}!important;transform:translate(${offX}px,${offY}px) scale(${scale / 100})!important;mix-blend-mode:${diff ? 'difference' : 'normal'}!important;pointer-events:${locked ? 'none' : 'auto'}!important;cursor:${locked ? 'default' : 'grab'}!important;`;
    if (xInp) xInp.value = String(offX);
    if (yInp) yInp.value = String(offY);
  }

  function loadFile(file: File): void {
    if (objUrl) URL.revokeObjectURL(objUrl);
    imgEl?.remove();
    objUrl = URL.createObjectURL(file);
    imgEl = h('img', { class: 'kestrel-mockup-img', src: objUrl, alt: '' }) as HTMLImageElement;
    let drag: { sx: number; sy: number; ox: number; oy: number } | null = null;
    imgEl.addEventListener('pointerdown', (e) => {
      if (locked || e.button !== 0) return;
      e.preventDefault();
      drag = { sx: e.clientX, sy: e.clientY, ox: offX, oy: offY };
      try { imgEl!.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    });
    imgEl.addEventListener('pointermove', (e) => {
      if (!drag) return;
      offX = Math.round(drag.ox + e.clientX - drag.sx);
      offY = Math.round(drag.oy + e.clientY - drag.sy);
      syncStyle();
    });
    const end = () => { drag = null; };
    imgEl.addEventListener('pointerup', end);
    imgEl.addEventListener('pointercancel', end);

    document.documentElement.append(imgEl);
    syncStyle();
    renderControls();
  }

  function renderControls(): void {
    clear(controlsBox);
    xInp = null;
    yInp = null;
    if (!imgEl) return;
    const xi = h('input', { class: 'inp', type: 'number', value: String(offX) }) as HTMLInputElement;
    const yi = h('input', { class: 'inp', type: 'number', value: String(offY) }) as HTMLInputElement;
    xInp = xi;
    yInp = yi;
    xi.addEventListener('input', () => { offX = Number(xi.value) || 0; syncStyle(); });
    yi.addEventListener('input', () => { offY = Number(yi.value) || 0; syncStyle(); });

    controlsBox.append(
      sliderRow(tr('Прозрачность', 'Opacity'), opacity, 0, 100, 2, '%', (v) => { opacity = v; syncStyle(); }),
      sliderRow(tr('Масштаб', 'Scale'), scale, 25, 200, 1, '%', (v) => { scale = v; syncStyle(); }),
      section(tr('Наложение', 'Blend mode'),
        segmented<'normal' | 'diff'>([['normal', tr('Обычный', 'Normal')], ['diff', 'Difference (1px)']], diff ? 'diff' : 'normal', (v) => {
          diff = v === 'diff';
          syncStyle();
        })),
      switchRow(tr('Пропускать клики к сайту', 'Click-through lock'), locked, (on) => { locked = on; syncStyle(); }),
      h('div', { class: 'btnrow' },
        h('div', { style: 'flex:1' }, h('span', { class: 'note' }, 'X (px)'), xi),
        h('div', { style: 'flex:1' }, h('span', { class: 'note' }, 'Y (px)'), yi)),
      h('div', { class: 'btnrow' },
        button(tr('Сброс позиции', 'Reset position'), () => { offX = 0; offY = 0; scale = 100; syncStyle(); }, { icon: 'refresh' }),
        button(tr('Убрать макет', 'Clear'), () => {
          imgEl?.remove(); imgEl = null;
          if (objUrl) { URL.revokeObjectURL(objUrl); objUrl = null; }
          renderControls();
        }, { icon: 'trash' })),
    );
  }

  const fileInp = h('input', { type: 'file', accept: 'image/*', style: 'display:none' }) as HTMLInputElement;
  fileInp.addEventListener('change', () => {
    const f = fileInp.files?.[0];
    if (f) loadFile(f);
    fileInp.value = '';
  });

  const dz = h('div', { class: 'dropzone' },
    icon('image', 24),
    h('b', null, tr('Перетащи скрин макета или нажми', 'Drop mockup PNG or click')),
    h('span', { class: 'note', style: 'margin:0' }, tr('Работает локально в памяти, ничего не загружается.', 'Stays local in memory, nothing is uploaded.')));
  dz.addEventListener('click', () => fileInp.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) loadFile(f);
  });

  const onKey = (e: KeyboardEvent) => {
    if (!imgEl || locked || ctx.isOwn(e.target)) return;
    const step = e.shiftKey ? 10 : 1;
    if (e.key === 'ArrowLeft') offX -= step;
    else if (e.key === 'ArrowRight') offX += step;
    else if (e.key === 'ArrowUp') offY -= step;
    else if (e.key === 'ArrowDown') offY += step;
    else return;
    e.preventDefault();
    syncStyle();
  };
  document.addEventListener('keydown', onKey, true);

  ctx.body.append(dz, fileInp, controlsBox);

  return () => {
    document.removeEventListener('keydown', onKey, true);
    imgEl?.remove();
    if (objUrl) URL.revokeObjectURL(objUrl);
  };
}
