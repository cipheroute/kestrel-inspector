// Outlines & grids: flex direction + gap, CSS Grid track lines, Overflow Hunter,
// Z-Index / Stacking Context X-Ray, and Keyboard Focus Order (Tab) overlay.

function mountOutline(ctx: ToolCtx): () => void {
  const state = { all: false, flex: true, grid: true, overflow: false, stacking: false, focus: false };
  let boxes: HTMLElement[] = [];
  let focusSvg: SVGSVGElement | null = null;
  const infoList = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });

  function parseTracks(template: string): number[] {
    return template.trim().split(/\s+/).map((v) => parseFloat(v)).filter((n) => Number.isFinite(n) && n > 0);
  }

  function stackingReason(cs: CSSStyleDeclaration): string | null {
    const z = cs.zIndex;
    const pos = cs.position;
    if (pos === 'fixed' || pos === 'sticky') return `${pos} z:${z}`;
    if (z !== 'auto' && pos !== 'static') return `z:${z}`;
    if (parseFloat(cs.opacity) < 1) return `opacity:${cs.opacity}`;
    if (cs.transform !== 'none') return 'transform';
    if (cs.filter !== 'none') return 'filter';
    if (cs.backdropFilter && cs.backdropFilter !== 'none') return 'backdrop-filter';
    if (cs.isolation === 'isolate') return 'isolation';
    return null;
  }

  function drawFocusOrder(): void {
    focusSvg?.remove();
    focusSvg = null;
    if (!state.focus) return;
    const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const raw: { el: HTMLElement; ti: number; domIdx: number; r: DOMRect }[] = [];
    let idx = 0;
    walkElements(document.body || document.documentElement, (el) => {
      if (!(el instanceof HTMLElement) || !el.matches(sel)) return;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > window.innerHeight) return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const ti = Math.max(0, el.tabIndex || 0);
      raw.push({ el, ti, domIdx: idx++, r });
    }, 5000);
    raw.sort((a, b) => {
      if (a.ti > 0 && b.ti > 0) return a.ti - b.ti || a.domIdx - b.domIdx;
      if (a.ti > 0) return -1;
      if (b.ti > 0) return 1;
      return a.domIdx - b.domIdx;
    });
    const SVG = 'http://www.w3.org/2000/svg';
    focusSvg = document.createElementNS(SVG, 'svg');
    focusSvg.setAttribute('class', 'mline');
    focusSvg.setAttribute('width', '100%');
    focusSvg.setAttribute('height', '100%');
    ctx.layer.append(focusSvg);

    const pts = raw.slice(0, 80);
    for (let i = 0; i < pts.length; i++) {
      const { r } = pts[i];
      const cx = r.left + Math.min(12, r.width / 2);
      const cy = r.top + Math.min(12, r.height / 2);
      if (i > 0) {
        const prev = pts[i - 1].r;
        const px = prev.left + Math.min(12, prev.width / 2);
        const py = prev.top + Math.min(12, prev.height / 2);
        const l = document.createElementNS(SVG, 'line');
        l.setAttribute('x1', String(px)); l.setAttribute('y1', String(py));
        l.setAttribute('x2', String(cx)); l.setAttribute('y2', String(cy));
        l.style.stroke = 'rgba(255,107,61,.65)';
        l.style.strokeDasharray = '4 3';
        focusSvg.append(l);
      }
      const badgeEl = h('div', { class: 'fbadge', style: `left:${cx}px;top:${cy}px` }, String(i + 1));
      ctx.layer.append(badgeEl);
      boxes.push(badgeEl);
    }
  }

  function draw(): void {
    boxes.forEach((b) => b.remove());
    boxes = [];
    focusSvg?.remove();
    focusSvg = null;
    clear(infoList);
    if (!state.flex && !state.grid && !state.overflow && !state.stacking && !state.focus) return;

    const vw = document.documentElement.clientWidth;
    const offenders: { el: Element; px: number }[] = [];
    const stackers: { el: Element; reason: string; z: number }[] = [];

    walkElements(document.body || document.documentElement, (el) => {
      if (boxes.length >= 440) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const r = el.getBoundingClientRect();

      if (state.overflow && r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
        const px = Math.round(Math.max(r.right - vw, -r.left));
        offenders.push({ el, px });
        const ob = h('div', { class: 'obox overflow', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` },
          h('span', null, `overflow +${px}px`));
        ctx.layer.append(ob);
        boxes.push(ob);
      }

      if (state.stacking && r.width >= 8 && r.height >= 8 && r.bottom >= 0 && r.top <= window.innerHeight) {
        const reason = stackingReason(cs);
        if (reason) {
          const zNum = parseInt(cs.zIndex, 10) || 0;
          stackers.push({ el, reason, z: zNum });
          const zb = h('div', { class: 'zbox', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` },
            h('span', null, reason));
          ctx.layer.append(zb);
          boxes.push(zb);
        }
      }

      const isFlex = cs.display.includes('flex'), isGrid = cs.display.includes('grid');
      if (!((isFlex && state.flex) || (isGrid && state.grid))) return;
      if (r.bottom < 0 || r.top > window.innerHeight || r.width < 8 || r.height < 8) return;

      const gap = [cs.rowGap, cs.columnGap].filter((g) => g && g !== 'normal' && g !== '0px');
      const dir = isFlex ? ` ${cs.flexDirection === 'column' ? 'col' : 'row'}` : '';
      const b = h('div', { class: isGrid ? 'obox grid' : 'obox flex', style: `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px` },
        h('span', null, `${isGrid ? 'grid' : 'flex'}${dir}${gap.length ? ` · gap ${[...new Set(gap)].join(' ')}` : ''}`));

      if (isGrid) {
        const cols = parseTracks(cs.gridTemplateColumns);
        const rows = parseTracks(cs.gridTemplateRows);
        const colGap = parseFloat(cs.columnGap) || 0;
        const rowGap = parseFloat(cs.rowGap) || 0;
        let x = parseFloat(cs.paddingLeft) || 0;
        for (let i = 0; i < cols.length - 1 && i < 24; i++) {
          x += cols[i] + colGap / 2;
          b.append(h('div', { class: 'gtrack vt', style: `left:${x}px` }));
          x += colGap / 2;
        }
        let y = parseFloat(cs.paddingTop) || 0;
        for (let i = 0; i < rows.length - 1 && i < 24; i++) {
          y += rows[i] + rowGap / 2;
          b.append(h('div', { class: 'gtrack hz', style: `top:${y}px` }));
          y += rowGap / 2;
        }
      }

      ctx.layer.append(b);
      boxes.push(b);
    }, 6000);

    drawFocusOrder();

    if (state.overflow) {
      infoList.append(
        h('p', { class: 'lbl', style: 'margin:0' }, `${tr('Вылезают за экран', 'Overflowing viewport')} · ${offenders.length}`),
        offenders.length
          ? h('div', { class: 'outline' }, offenders.slice(0, 30).map((o) => {
              const item = h('button', { class: 'oitem' }, badge(`+${o.px}px`, 'bad'), elementLabel(o.el));
              item.addEventListener('click', () => o.el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }));
              return item;
            }))
          : h('p', { class: 'muted' }, tr('Горизонтального переполнения не найдено.', 'No horizontal overflow found.')),
      );
    }

    if (state.stacking) {
      stackers.sort((a, b) => b.z - a.z);
      infoList.append(
        h('p', { class: 'lbl', style: 'margin:0' }, `${tr('Контексты наложения', 'Stacking contexts')} · ${stackers.length}`),
        stackers.length
          ? h('div', { class: 'outline' }, stackers.slice(0, 30).map((s) => {
              const item = h('button', { class: 'oitem' }, badge(s.reason, 'ok'), elementLabel(s.el));
              item.addEventListener('click', () => s.el.scrollIntoView({ behavior: 'smooth', block: 'center' }));
              return item;
            }))
          : h('p', { class: 'muted' }, tr('Контексты наложения не найдены.', 'No stacking contexts found.')),
      );
    }
  }

  let timer = 0;
  const redraw = () => { clearTimeout(timer); timer = window.setTimeout(draw, 60); };

  ctx.body.append(
    switchRow(tr('Контуры всех блоков', 'Outline every block'), state.all, (on) => { state.all = on; bg({ type: 'outline', on }); }),
    switchRow(tr('Flex-контейнеры', 'Flex containers'), state.flex, (on) => { state.flex = on; draw(); }, tr('Синие, направление и gap', 'Blue, direction & gap')),
    switchRow(tr('Grid-контейнеры и треки', 'Grid containers & tracks'), state.grid, (on) => { state.grid = on; draw(); }, tr('Фиолетовые, линии колонок/строк', 'Purple, column/row track lines')),
    switchRow(tr('Охотник за overflow', 'Overflow hunter'), state.overflow, (on) => { state.overflow = on; draw(); }, tr('Блоки, ломающие ширину страницы', 'Blocks overflowing viewport width')),
    switchRow(tr('Слои (z-index X-Ray)', 'Stacking & z-index X-Ray'), state.stacking, (on) => { state.stacking = on; draw(); }, tr('Показывает, какой родитель перекрывает z-index', 'Shows which parent traps z-index')),
    switchRow(tr('Порядок Tab (Focus order)', 'Focus order (Tab)'), state.focus, (on) => { state.focus = on; draw(); }, tr('Нумерация навигации с клавиатуры', 'Keyboard navigation sequence')),
    infoList,
    h('p', { class: 'note', style: 'margin:0' }, tr('Показывается то, что видно на экране; при прокрутке обновляется.', 'Shows what is on screen and updates as you scroll.')),
  );
  draw();
  window.addEventListener('scroll', redraw, true);
  window.addEventListener('resize', redraw);
  return () => {
    window.removeEventListener('scroll', redraw, true);
    window.removeEventListener('resize', redraw);
    boxes.forEach((b) => b.remove());
    focusSvg?.remove();
    if (state.all) bg({ type: 'outline', on: false });
  };
}
