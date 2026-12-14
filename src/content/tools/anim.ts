// Animation & Transition Inspector via Web Animations API (document.getAnimations).
// Supports global slow-mo (0.1x / 0.25x / 0.5x / 1x / 2x), pause, easing display, and element highlight.

function mountAnim(ctx: ToolCtx): () => void {
  let speed: 'pause' | number = 1;
  let anims: Animation[] = [];
  const origRates = new WeakMap<Animation, number>();
  const pausedByUs = new WeakSet<Animation>();
  const hl = makeHighlighter(ctx.layer);
  const list = h('div', { class: 'plist' });
  const countEl = h('b', null, '0');

  function scan(): void {
    try {
      anims = document.getAnimations().filter((a) => {
        const tgt = (a.effect as KeyframeEffect | null)?.target;
        return !isPanelNode(tgt ?? null);
      });
      for (const a of anims) {
        if (!origRates.has(a)) origRates.set(a, a.playbackRate);
      }
    } catch {
      anims = [];
    }
    countEl.textContent = String(anims.length);
    applySpeed();
    renderList();
  }

  function applySpeed(): void {
    for (const a of anims) {
      try {
        if (speed === 'pause') {
          if (a.playState === 'running') {
            pausedByUs.add(a);
            a.pause();
          }
        } else {
          a.playbackRate = speed;
          if (pausedByUs.has(a)) {
            pausedByUs.delete(a);
            a.play();
          }
        }
      } catch { /* finished or detached */ }
    }
  }

  function animName(a: Animation): string {
    const anyA = a as Animation & { animationName?: string; transitionProperty?: string };
    if (anyA.animationName) return `@keyframes ${anyA.animationName}`;
    if (anyA.transitionProperty) return `transition: ${anyA.transitionProperty}`;
    return a.id || 'WAAPI';
  }

  function renderList(): void {
    clear(list);
    if (!anims.length) {
      list.append(h('div', { class: 'prow' }, h('span', { class: 'muted' }, tr('Активных анимаций не найдено.', 'No active animations found.'))));
      return;
    }
    for (const a of anims.slice(0, 40)) {
      const eff = a.effect as KeyframeEffect | null;
      const tgt = eff?.target instanceof Element ? eff.target : null;
      const timing = eff?.getTiming?.();
      const dur = timing?.duration === 'auto' ? 'auto' : timing?.duration != null ? `${Math.round(Number(timing.duration))}ms` : '—';
      const easing = timing?.easing || 'linear';
      const row = h('div', { class: 'prow', style: 'cursor:pointer' },
        h('div', { class: 'fmeta', style: 'min-width:0;flex:1' },
          h('b', { style: 'font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, animName(a)),
          h('span', null, `${tgt ? elementLabel(tgt) : 'document'} · ${dur} · ${easing}`)),
        badge(a.playState, a.playState === 'running' ? 'ok' : 'warn'));
      row.addEventListener('mouseenter', () => { if (tgt) hl.show(tgt); });
      row.addEventListener('mouseleave', () => hl.hide());
      row.addEventListener('click', () => {
        if (!tgt) return;
        tgt.scrollIntoView({ behavior: 'smooth', block: 'center' });
        hl.show(tgt);
      });
      list.append(row);
    }
  }

  const speeds: [string, 'pause' | number][] = [
    [tr('Пауза', 'Pause'), 'pause'],
    ['0.1×', 0.1],
    ['0.25×', 0.25],
    ['0.5×', 0.5],
    ['1×', 1],
    ['2×', 2],
  ];

  ctx.body.append(
    section(tr('Скорость анимаций на странице', 'Page playback speed'),
      segmented(speeds.map(([lbl, v]) => [String(v), lbl]), String(speed), (val) => {
        speed = val === 'pause' ? 'pause' : Number(val);
        applySpeed();
        renderList();
      })),
    h('div', { class: 'kv' }, h('span', null, tr('Найдено анимаций', 'Animations found')), countEl),
    list,
    h('div', { class: 'btnrow' }, button(tr('Пересканировать', 'Rescan'), () => scan(), { icon: 'refresh' })),
    h('p', { class: 'note', style: 'margin:0' }, tr('При закрытии инструмента скорость 1× автоматически вернётся.', 'Closing this tool restores 1× speed automatically.')),
  );

  scan();
  return () => {
    hl.remove();
    for (const a of anims) {
      try {
        a.playbackRate = origRates.get(a) ?? 1;
        if (pausedByUs.has(a)) a.play();
      } catch { /* ignore */ }
    }
  };
}
