// Smart Dark Mode per site: auto-detects already dark pages, offers Smart CSS (preserves position:fixed)
// and Filter+ with live brightness, contrast, and sepia sliders.

async function autoRow(tool: 'dark' | 'inject', label: string, note: string): Promise<HTMLElement> {
  const host = location.hostname;
  const box = h('div');
  const flag = tool === 'dark' ? 'autoDark' : 'autoInject';
  const render = async () => {
    const access = await bg<boolean>({ type: 'hasPerm', origins: [`*://${host}/*`] }).catch(() => false);
    const on = access && !!(await getSite())[flag];
    clear(box);
    box.append(on
      ? h('div', { class: 'autobox' },
        h('div', { class: 'fmeta' }, h('b', { style: 'font-weight:500' }, label), h('span', null, tr('Включено для этого сайта.', 'On for this site.'))),
        button(tr('Выключить', 'Turn off'), async () => { await setSite({ [flag]: false }); await render(); }))
      : h('div', { class: 'autobox' },
        h('div', { class: 'fmeta' }, h('b', { style: 'font-weight:500' }, label), h('span', null, note)),
        button(tr('Разрешить', 'Allow'), () => bg({ type: 'openPermit', tool, host }))));
  };
  await render();
  onPermsChanged(box, render);
  return box;
}

function mountDark(ctx: ToolCtx): void {
  const host = location.hostname;
  const pageBg = document.body ? effectiveBgColor(document.body) : { r: 255, g: 255, b: 255, a: 1 };
  const alreadyDark = relativeLuminance(pageBg.r, pageBg.g, pageBg.b) < 0.2;

  getSite().then(async (site) => {
    let darkOn = !!site.dark;
    const opts: DarkOpts = {
      mode: site.darkOpts?.mode ?? 'filter',
      brightness: site.darkOpts?.brightness ?? 96,
      contrast: site.darkOpts?.contrast ?? 100,
      sepia: site.darkOpts?.sepia ?? 0,
    };

    const slidersBox = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
    const apply = async (persist = true) => {
      await bg({ type: 'dark', on: darkOn, opts });
      if (persist) await setSite({ dark: darkOn, darkOpts: opts });
    };

    let saveTick = 0;
    const debouncedSave = () => {
      clearTimeout(saveTick);
      saveTick = window.setTimeout(() => { setSite({ dark: darkOn, darkOpts: opts }); }, 250);
    };

    const renderSliders = () => {
      clear(slidersBox);
      if (opts.mode !== 'filter') return;
      slidersBox.append(
        sliderRow(tr('Яркость', 'Brightness'), opts.brightness ?? 96, 70, 120, 2, '%', (v) => { opts.brightness = v; if (darkOn) { apply(false); debouncedSave(); } }),
        sliderRow(tr('Контраст', 'Contrast'), opts.contrast ?? 100, 80, 130, 2, '%', (v) => { opts.contrast = v; if (darkOn) { apply(false); debouncedSave(); } }),
        sliderRow(tr('Сепия', 'Sepia'), opts.sepia ?? 0, 0, 40, 2, '%', (v) => { opts.sepia = v; if (darkOn) { apply(false); debouncedSave(); } }),
      );
    };
    renderSliders();

    const autoEl = await autoRow('dark', tr('Включать сама при заходе', 'Turn on by itself'),
      tr('Без клика по значку. Нужен доступ к этому сайту.', 'Without clicking the icon. Needs access to this site.'));

    ctx.body.append(
      ...(alreadyDark ? [h('div', { class: 'kv' }, h('span', null, tr('Фон страницы', 'Page background')), badge(tr('Уже тёмный', 'Already dark'), 'ok'))] : []),
      switchRow(tr(`Тёмная тема на ${host}`, `Dark mode on ${host}`), darkOn, async (on) => {
        darkOn = on;
        await apply(true);
      }, tr('Запоминается для этого сайта.', 'Remembered for this site.')),
      section(tr('Режим', 'Mode'), segmented<'filter' | 'scheme'>([
        ['filter', tr('Фильтр+', 'Filter+')],
        ['scheme', tr('Умный CSS', 'Smart CSS')],
      ], opts.mode ?? 'filter', async (m) => {
        opts.mode = m;
        renderSliders();
        await apply(true);
      })),
      slidersBox,
      autoEl,
      h('p', { class: 'note', style: 'margin:0' }, tr(
        'Фильтр+ инвертирует светлые сайты, сохраняя фото. Умный CSS не ломает position: fixed.',
        'Filter+ inverts light pages while preserving media. Smart CSS keeps position: fixed intact.')),
    );
  });
}
