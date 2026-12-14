// Ruler: document-coordinate line measurements (survives scroll) + Hover-Redline element-to-element distances.

const RULER_COLORS = ['#FF6B3D', '#3DA5FF', '#2ECC71', '#B066FF', '#F2B544', '#FF4D8D'];

interface Measure {
  color: string;
  x1: number; y1: number; x2: number; y2: number; // stored in document coordinates
  drawn: boolean;
  g: SVGGElement;
  line: SVGLineElement;
  tag: HTMLElement;
}

function mountRuler(ctx: ToolCtx): () => void {
  const SVG = 'http://www.w3.org/2000/svg';
  const cap = ctx.addCapture();
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'mline');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  ctx.layer.append(svg);

  let mode: 'lines' | 'redline' = 'lines';
  const measures: Measure[] = [];
  let active = -1;
  let dragging = false;
  let colorIndex = 0;

  let redA: Element | null = null;
  let redB: Element | null = null;
  const redBoxA = makeHighlighter(ctx.layer, 'hl pinned');
  const redBoxB = makeHighlighter(ctx.layer, 'hl');
  const redG = document.createElementNS(SVG, 'g');
  svg.append(redG);
  const redTags: HTMLElement[] = [];

  const SNAP = 12;
  const snapBoxX = makeHighlighter(ctx.layer, 'hl soft');
  const snapBoxY = makeHighlighter(ctx.layer, 'hl soft');
  const guideX = h('div', { class: 'guide gx', style: 'display:none' });
  const guideY = h('div', { class: 'guide gy', style: 'display:none' });
  ctx.layer.append(guideX, guideY);

  function hideSnap(): void {
    snapBoxX.hide(); snapBoxY.hide();
    guideX.style.display = guideY.style.display = 'none';
  }

  function clearRedline(): void {
    clear(redG);
    redTags.splice(0).forEach((x) => x.remove());
  }

  function drawRedline(): void {
    clearRedline();
    if (mode !== 'redline' || !redA || !redB || redA === redB) return;
    const a = redA.getBoundingClientRect();
    const b = redB.getBoundingClientRect();
    const addLine = (x1: number, y1: number, x2: number, y2: number, dist: number) => {
      if (dist <= 0) return;
      const l = document.createElementNS(SVG, 'line');
      l.setAttribute('x1', String(x1)); l.setAttribute('y1', String(y1));
      l.setAttribute('x2', String(x2)); l.setAttribute('y2', String(y2));
      l.style.stroke = '#FF3D9A';
      redG.append(l);
      const tg = h('div', { class: 'mtag', style: `background:#FF3D9A;left:${(x1 + x2) / 2 + 4}px;top:${(y1 + y2) / 2 - 10}px` }, `${Math.round(dist)}px`);
      ctx.layer.append(tg);
      redTags.push(tg);
    };
    const midY = (a.top + a.bottom) / 2;
    const midX = (a.left + a.right) / 2;
    if (b.left > a.right) addLine(a.right, midY, b.left, midY, b.left - a.right);
    else if (a.left > b.right) addLine(b.right, midY, a.left, midY, a.left - b.right);
    if (b.top > a.bottom) addLine(midX, a.bottom, midX, b.top, b.top - a.bottom);
    else if (a.top > b.bottom) addLine(midX, b.bottom, midX, a.top, a.top - b.bottom);
    // Inside parent/nested gap
    if (a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom) {
      addLine(b.left, midY, a.left, midY, a.left - b.left);
      addLine(a.right, midY, b.right, midY, b.right - a.right);
      addLine(midX, b.top, midX, a.top, a.top - b.top);
      addLine(midX, a.bottom, midX, b.bottom, b.bottom - a.bottom);
    }
  }

  function snapPoint(vx: number, vy: number): { vx: number; vy: number; ex: Element | null; ey: Element | null } {
    const candidates = new Set<Element>();
    const offsets = [[0, 0], [SNAP, 0], [-SNAP, 0], [0, SNAP], [0, -SNAP]];
    for (const [dx, dy] of offsets) {
      for (const el of deepElementsFromPoint(vx + dx, vy + dy).slice(0, 8)) {
        if (ctx.isOwn(el) || el === document.documentElement || el === document.body) continue;
        candidates.add(el);
      }
    }
    let bx = { d: SNAP + 1, v: vx, el: null as Element | null };
    let by = { d: SNAP + 1, v: vy, el: null as Element | null };
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const nearV = vy >= r.top - SNAP && vy <= r.bottom + SNAP;
      const nearH = vx >= r.left - SNAP && vx <= r.right + SNAP;
      if (nearV) for (const ex of [r.left, r.right]) { const d = Math.abs(ex - vx); if (d < bx.d) bx = { d, v: ex, el }; }
      if (nearH) for (const ey of [r.top, r.bottom]) { const d = Math.abs(ey - vy); if (d < by.d) by = { d, v: ey, el }; }
    }
    return { vx: Math.round(bx.v), vy: Math.round(by.v), ex: bx.el, ey: by.el };
  }

  function atDoc(e: PointerEvent): [number, number] {
    if (!settings.rulerSnap) {
      hideSnap();
      return [Math.round(e.clientX + window.scrollX), Math.round(e.clientY + window.scrollY)];
    }
    const p = snapPoint(e.clientX, e.clientY);
    if (p.ex) { snapBoxX.show(p.ex); guideX.style.cssText = `display:block;left:${p.vx}px`; } else { snapBoxX.hide(); guideX.style.display = 'none'; }
    if (p.ey && p.ey !== p.ex) snapBoxY.show(p.ey); else snapBoxY.hide();
    if (p.ey) guideY.style.cssText = `display:block;top:${p.vy}px`; else guideY.style.display = 'none';
    return [Math.round(p.vx + window.scrollX), Math.round(p.vy + window.scrollY)];
  }

  function addMeasure(): void {
    const color = RULER_COLORS[colorIndex++ % RULER_COLORS.length];
    const g = document.createElementNS(SVG, 'g');
    const line = document.createElementNS(SVG, 'line');
    line.style.stroke = color;
    const a = document.createElementNS(SVG, 'circle');
    const b = document.createElementNS(SVG, 'circle');
    for (const dot of [a, b]) { dot.setAttribute('r', '3'); dot.style.fill = color; }
    g.append(line, a, b);
    g.style.display = 'none';
    svg.append(g);
    const tag = h('div', { class: 'mtag', style: `display:none;background:${color}` });
    ctx.layer.append(tag);
    measures.push({ color, x1: 0, y1: 0, x2: 0, y2: 0, drawn: false, g, line, tag });
    active = measures.length - 1;
  }

  function stats(m: Measure): { w: number; h: number; d: number; a: number } {
    return {
      w: Math.round(Math.abs(m.x2 - m.x1)),
      h: Math.round(Math.abs(m.y2 - m.y1)),
      d: Math.round(Math.hypot(m.x2 - m.x1, m.y2 - m.y1)),
      a: Math.round((Math.atan2(m.y1 - m.y2, m.x2 - m.x1) * 180) / Math.PI),
    };
  }

  function draw(m: Measure): void {
    const vx1 = m.x1 - window.scrollX, vy1 = m.y1 - window.scrollY;
    const vx2 = m.x2 - window.scrollX, vy2 = m.y2 - window.scrollY;
    const [a, b] = Array.from(m.g.querySelectorAll('circle'));
    m.line.setAttribute('x1', String(vx1)); m.line.setAttribute('y1', String(vy1));
    m.line.setAttribute('x2', String(vx2)); m.line.setAttribute('y2', String(vy2));
    a.setAttribute('cx', String(vx1)); a.setAttribute('cy', String(vy1));
    b.setAttribute('cx', String(vx2)); b.setAttribute('cy', String(vy2));
    m.g.style.display = mode === 'lines' && m.drawn ? '' : 'none';
    const s = stats(m);
    m.tag.textContent = `${s.d} px · ${s.w} × ${s.h}`;
    m.tag.style.display = mode === 'lines' && m.drawn ? 'block' : 'none';
    m.tag.style.left = `${(vx1 + vx2) / 2 + 10}px`;
    m.tag.style.top = `${(vy1 + vy2) / 2 + 10}px`;
  }

  function drawAll(): void {
    for (const m of measures) draw(m);
    if (redA) redBoxA.show(redA);
    if (redB) redBoxB.show(redB);
    drawRedline();
  }

  function remove(i: number): void {
    const [m] = measures.splice(i, 1);
    m.g.remove();
    m.tag.remove();
    if (!measures.length) addMeasure();
    active = Math.min(active, measures.length - 1);
    renderBody();
  }

  function renderBody(): void {
    clear(ctx.body);
    ctx.body.append(
      segmented<'lines' | 'redline'>([['lines', tr('Линии', 'Lines')], ['redline', tr('Между блоками', 'Redline')]], mode, (v) => {
        mode = v;
        hideSnap();
        redBoxA.hide(); redBoxB.hide(); clearRedline();
        drawAll();
        renderBody();
      }),
    );

    if (mode === 'redline') {
      ctx.body.append(
        h('div', { class: 'kv' }, h('span', null, tr('Элемент A', 'Element A')), h('b', null, redA ? elementLabel(redA) : tr('кликни на странице', 'click on page'))),
        h('div', { class: 'kv' }, h('span', null, tr('Элемент B', 'Element B')), h('b', null, redB ? elementLabel(redB) : tr('наведи курсор', 'hover element'))),
        h('p', { class: 'note', style: 'margin:0' }, tr('Кликни по первому блоку, затем наведи на второй — покажет зазоры в px.', 'Click the first block, then hover another to see gaps in px.')),
      );
      return;
    }

    const list = h('div', { class: 'mlist' });
    measures.forEach((m, i) => {
      const s = stats(m);
      const del = h('button', { class: 'wbtn', title: tr('Удалить', 'Delete'), 'aria-label': tr('Удалить', 'Delete') }, icon('trash', 15));
      del.addEventListener('click', (e) => { e.stopPropagation(); remove(i); });
      const card = h('div', { class: i === active ? 'mcard on' : 'mcard', role: 'button', tabindex: '0', style: `--mc:${m.color}` },
        h('div', { class: 'mhead' }, h('span', { class: 'mdot' }), h('b', null, `${tr('Замер', 'Measure')} ${i + 1}`), del),
        m.drawn
          ? h('div', { class: 'mgrid' },
              h('span', null, t('mWidth')), h('b', null, `${s.w} px`),
              h('span', null, t('mHeight')), h('b', null, `${s.h} px`),
              h('span', null, t('mDist')), h('b', null, `${s.d} px`),
              h('span', null, t('mAngle')), h('b', null, `${s.a}°`))
          : h('p', { class: 'muted', style: 'font-size:12px' }, t('noMeasure')));
      card.addEventListener('click', () => { active = i; renderBody(); });
      list.append(card);
    });
    const add = button(tr('Ещё замер', 'Add measure'), () => { addMeasure(); renderBody(); }, { icon: 'plus' });
    const clearAll = button(tr('Очистить', 'Clear'), () => {
      measures.splice(0).forEach((m) => { m.g.remove(); m.tag.remove(); });
      colorIndex = 0;
      addMeasure();
      renderBody();
    });
    ctx.body.append(
      switchRow(tr('Прилипать к краям элементов', 'Snap to element edges'), settings.rulerSnap, (on) => {
        settings.rulerSnap = on;
        saveSettings();
        if (!on) hideSnap();
      }, tr('Концы линии цепляются за границы блоков на странице.', 'Line ends catch the borders of blocks on the page.')),
      list, h('div', { class: 'btnrow' }, add, clearAll),
      h('p', { class: 'note', style: 'margin:0' }, tr('Shift — ровная линия. Координаты привязаны к странице (не едут при скролле).', 'Shift — straight line. Coordinates stay pinned on scroll.')));
  }

  function point(e: PointerEvent, m: Measure): [number, number] {
    let [x, y] = atDoc(e);
    if (e.shiftKey) {
      if (Math.abs(x - m.x1) > Math.abs(y - m.y1)) y = m.y1; else x = m.x1;
    }
    return [x, y];
  }

  const pickRed = (e: PointerEvent): Element | null => {
    cap.style.pointerEvents = 'none';
    const el = deepElementFromPoint(e.clientX, e.clientY);
    cap.style.pointerEvents = '';
    return el && !ctx.isOwn(el) ? el : null;
  };

  cap.addEventListener('pointerdown', (e) => {
    if (mode === 'redline') {
      const el = pickRed(e);
      if (el) { redA = el; redBoxA.show(el); drawRedline(); renderBody(); }
      return;
    }
    const m = measures[active];
    if (!m) return;
    const [x, y] = atDoc(e);
    m.x1 = m.x2 = x;
    m.y1 = m.y2 = y;
    m.drawn = true;
    dragging = true;
    try { cap.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    draw(m);
  });

  const onMove = rafThrottle((e: PointerEvent) => {
    if (mode === 'redline') {
      const el = pickRed(e);
      if (el) { redB = el; redBoxB.show(el); drawRedline(); }
      return;
    }
    const m = measures[active];
    if (!dragging || !m) { atDoc(e); return; }
    [m.x2, m.y2] = point(e, m);
    draw(m);
  });

  cap.addEventListener('pointermove', onMove);
  cap.addEventListener('pointerup', () => {
    if (!dragging) return;
    dragging = false;
    renderBody();
  });

  const onScroll = () => drawAll();
  window.addEventListener('scroll', onScroll, true);

  addMeasure();
  renderBody();
  cap.addEventListener('pointerleave', () => hideSnap());
  return () => {
    onMove.cancel();
    window.removeEventListener('scroll', onScroll, true);
    svg.remove();
    measures.forEach((m) => m.tag.remove());
    clearRedline();
    redBoxA.remove();
    redBoxB.remove();
    snapBoxX.remove();
    snapBoxY.remove();
    guideX.remove();
    guideY.remove();
  };
}
