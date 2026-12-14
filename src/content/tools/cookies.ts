// Cookies & Web Storage (localStorage / sessionStorage): safe decoding, add/import/clear, and auto-JWT decoder.

interface CookieRow {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: string;
  expires?: number;
  full: boolean;
}

function pageCookies(): CookieRow[] {
  if (!document.cookie) return [];
  return document.cookie.split('; ').map((pair) => {
    const i = pair.indexOf('=');
    const name = i === -1 ? pair : pair.slice(0, i);
    const raw = i === -1 ? '' : pair.slice(i + 1);
    return { name, value: safeDecodeURI(raw), full: false };
  });
}

function mountCookies(ctx: ToolCtx): void {
  type StorageTab = 'cookies' | 'local' | 'session' | 'idb';
  const host = location.hostname;
  let tab: StorageTab = 'cookies';
  let rows: CookieRow[] = [];
  let full = false;
  let query = '';
  let showAdd = false;
  let redactExport = true;
  let nukeArmed = false;
  let nukeTimer = 0;

  const list = h('div', { class: 'cklist' });
  const addWrap = h('div');
  const moreBox = h('div');
  const status = h('p', { class: 'note', style: 'margin:0' });

  function getStore(): Storage {
    return tab === 'local' ? window.localStorage : window.sessionStorage;
  }

  async function load(): Promise<void> {
    if (tab === 'cookies') {
      full = await bg<boolean>({ type: 'hasPerm', permissions: ['cookies'], origins: [`*://${host}/*`] }).catch(() => false);
      if (full) {
        const all = await bg<chrome.cookies.Cookie[]>({ type: 'cookiesGet', url: location.href }).catch(() => []);
        rows = (all ?? []).map((c) => ({
          name: c.name, value: c.value, domain: c.domain, path: c.path,
          httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite, expires: c.expirationDate, full: true,
        }));
      } else {
        rows = pageCookies();
      }
    } else if (tab === 'idb') {
      const out: CookieRow[] = [];
      try {
        const dbs = (await indexedDB.databases?.()) ?? [];
        for (const d of dbs) {
          if (d.name) out.push({ name: `IndexedDB: ${d.name}`, value: `v${d.version ?? 1}`, full: false });
        }
      } catch { /* unsupported */ }
      try {
        if (typeof caches !== 'undefined') {
          for (const k of await caches.keys()) {
            const c = await caches.open(k);
            const keys = await c.keys();
            out.push({ name: `Cache: ${k}`, value: `${keys.length} entries`, full: false });
          }
        }
      } catch { /* unsupported */ }
      try {
        const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
        for (const r of regs) out.push({ name: 'ServiceWorker', value: r.scope, full: false });
      } catch { /* unsupported */ }
      rows = out;
      render();
      renderMore();
      return;
    } else {
      const st = getStore();
      const out: CookieRow[] = [];
      for (let i = 0; i < st.length; i++) {
        const k = st.key(i);
        if (k != null) out.push({ name: k, value: st.getItem(k) ?? '', full: false });
      }
      rows = out.sort((a, b) => a.name.localeCompare(b.name));
    }
    render();
    renderMore();
  }

  function renderMore(): void {
    clear(moreBox);
    if (tab !== 'cookies' || full) return;
    moreBox.append(h('div', { class: 'autobox' },
      h('div', { class: 'fmeta' }, h('b', { style: 'font-weight:500' }, tr('Показать все куки', 'Show all cookies')),
        h('span', null, tr('Сейчас видны только те, что видит сама страница. Скрытые (HttpOnly) — с разрешения.', 'Only cookies the page itself can see are shown. Hidden (HttpOnly) ones need permission.'))),
      button(tr('Разрешить', 'Allow'), () => bg({ type: 'openPermit', tool: 'cookies', permissions: ['cookies'], host }))));
  }

  async function save(row: CookieRow, value: string): Promise<void> {
    if (tab !== 'cookies') {
      getStore().setItem(row.name, value);
    } else if (row.full) {
      await bg({ type: 'cookiesSet', cookie: { url: location.href, name: row.name, value, domain: row.domain?.startsWith('.') ? row.domain : undefined, path: row.path, secure: row.secure, httpOnly: row.httpOnly, expirationDate: row.expires } });
    } else {
      document.cookie = `${row.name}=${encodeURIComponent(value)}; path=/`;
    }
    await load();
  }

  async function remove(row: CookieRow): Promise<void> {
    if (tab !== 'cookies') getStore().removeItem(row.name);
    else if (row.full) await bg({ type: 'cookiesRemove', url: location.href, name: row.name });
    else document.cookie = `${row.name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    await load();
  }

  function renderAdd(): void {
    clear(addWrap);
    if (!showAdd) return;
    const nameInp = h('input', { class: 'inp', type: 'text', placeholder: tr('Имя / ключ', 'Name / key'), spellcheck: 'false' }) as HTMLInputElement;
    const valInp = h('input', { class: 'inp', type: 'text', placeholder: tr('Значение', 'Value'), spellcheck: 'false' }) as HTMLInputElement;
    addWrap.append(h('div', { class: 'addbox' },
      nameInp, valInp,
      button(tr('Сохранить', 'Save'), async () => {
        const n = nameInp.value.trim();
        if (!n) return;
        await save({ name: n, value: valInp.value, full: tab === 'cookies' && full }, valInp.value);
        showAdd = false;
        renderAdd();
      }, { primary: true })));
  }

  function render(): void {
    if (tab === 'idb') {
      clear(list);
      for (const r of rows) {
        list.append(h('div', { class: 'ckrow' },
          h('div', { class: 'ckhead' }, h('b', null, r.name)),
          h('span', { class: 'ckflags' }, r.value)));
      }
      if (!rows.length) list.append(h('p', { class: 'muted' }, tr('IndexedDB, Cache и Service Workers пусты.', 'No IndexedDB, CacheStorage or Service Workers.')));
      status.textContent = `${tr('Всего', 'Total')}: ${rows.length}`;
      return;
    }
    clear(list);
    const shown = rows.filter((r) => !query || r.name.toLowerCase().includes(query) || r.value.toLowerCase().includes(query));
    let totalBytes = 0;
    for (const row of shown) {
      totalBytes += (row.name.length + row.value.length) * 2;
      const val = h('span', { class: 'ckval', contenteditable: 'true', spellcheck: 'false' }, row.value);
      val.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); val.blur(); } });
      val.addEventListener('blur', () => { const v = val.textContent ?? ''; if (v !== row.value) save(row, v); });
      const del = h('button', { class: 'wbtn', title: tr('Удалить', 'Delete'), 'aria-label': tr('Удалить', 'Delete') }, icon('trash', 15));
      del.addEventListener('click', () => remove(row));

      const jwt = tryParseJwt(row.value);
      const jwtBox = h('div', { class: 'jwtbox', style: 'display:none' });
      let jwtBtn: HTMLElement | null = null;
      if (jwt) {
        const btn = h('button', { class: 'linkbtn', style: 'font-family:var(--mono)' }, 'JWT');
        btn.addEventListener('click', () => {
          const open = jwtBox.style.display === 'none';
          jwtBox.style.display = open ? 'flex' : 'none';
          if (open && !jwtBox.hasChildNodes()) {
            jwtBox.append(
              h('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:6px' },
                h('b', { style: 'font-size:11px' }, 'JWT Payload'),
                jwt.expired !== undefined ? badge(jwt.expired ? tr('Истёк', 'Expired') : tr('Валидный', 'Active'), jwt.expired ? 'bad' : 'ok') : null),
              h('pre', { class: 'jwtpre' }, JSON.stringify(jwt.payload, null, 2)),
            );
          }
        });
        jwtBtn = btn;
      }

      const expStr = row.expires ? new Date(row.expires * 1000).toLocaleDateString() : '';
      const flags = [
        row.httpOnly ? 'HttpOnly' : '',
        row.secure ? 'Secure' : '',
        row.sameSite ? `SameSite=${row.sameSite}` : '',
        expStr,
        row.domain ?? '',
      ].filter(Boolean).join(' · ');

      list.append(h('div', { class: 'ckrow' },
        h('div', { class: 'ckhead' },
          h('b', null, row.name),
          h('span', { class: 'tacts', style: 'align-items:center;gap:4px' }, jwtBtn, copyButton(() => row.value, t('copy')), del)),
        val,
        flags ? h('span', { class: 'ckflags' }, flags) : null,
        jwtBox));
    }
    if (!shown.length) list.append(h('p', { class: 'muted' }, tr('Пусто.', 'Empty.')));
    status.textContent = `${tr('Всего', 'Total')}: ${rows.length} · ${formatBytes(totalBytes)}`;
  }

  const search = h('input', { class: 'inp', type: 'text', placeholder: tr('Поиск по имени или значению', 'Search by name or value'), spellcheck: 'false' });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); render(); });

  const exportBtn = button(tr('Экспорт', 'Export'), () => {
    const data = redactExport ? rows.map((r) => ({ ...r, value: redactSecrets(r.value) })) : rows;
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `${tab}-${host}.json`);
  }, { icon: 'download' });

  const importInp = h('input', { type: 'file', accept: 'application/json', style: 'display:none' }) as HTMLInputElement;
  importInp.addEventListener('change', async () => {
    const f = importInp.files?.[0];
    if (!f) return;
    try {
      const items = JSON.parse(await f.text()) as { name?: string; value?: string }[];
      if (Array.isArray(items)) {
        for (const it of items) {
          if (it?.name != null && it?.value != null) await save({ name: String(it.name), value: String(it.value), full: tab === 'cookies' && full }, String(it.value));
        }
      }
    } catch { /* ignore invalid json */ }
    importInp.value = '';
  });

  const addBtn = button(tr('Добавить', 'Add'), () => { showAdd = !showAdd; renderAdd(); }, { icon: 'plus' });
  const importBtn = button(tr('Импорт', 'Import'), () => importInp.click());

  const nukeBtn = h('button', { class: 'btn danger' }, icon('trash', 16), tr('Снести всё хранилище', 'Clear ALL storage')) as HTMLButtonElement;
  nukeBtn.addEventListener('click', async () => {
    if (!nukeArmed) {
      nukeArmed = true;
      nukeBtn.textContent = tr('Точно? Нажми ещё раз', 'Sure? Click again to wipe');
      clearTimeout(nukeTimer);
      nukeTimer = window.setTimeout(() => {
        nukeArmed = false;
        nukeBtn.replaceChildren(icon('trash', 16), tr('Снести всё хранилище', 'Clear ALL storage'));
      }, 4000);
      return;
    }
    clearTimeout(nukeTimer);
    nukeArmed = false;
    nukeBtn.replaceChildren(icon('trash', 16), tr('Снести всё хранилище', 'Clear ALL storage'));

    let cleared = 0;
    try { localStorage.clear(); cleared++; } catch { /* ignore */ }
    try { sessionStorage.clear(); cleared++; } catch { /* ignore */ }
    for (const c of pageCookies()) {
      document.cookie = `${c.name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
      cleared++;
    }
    if (full) {
      const all = await bg<chrome.cookies.Cookie[]>({ type: 'cookiesGet', url: location.href }).catch(() => []);
      for (const c of all ?? []) {
        await bg({ type: 'cookiesRemove', url: location.href, name: c.name }).catch(() => {});
        cleared++;
      }
    }
    try {
      const dbs = (await indexedDB.databases?.()) ?? [];
      await Promise.all(dbs.map((d) => d.name ? new Promise<void>((res) => {
        const req = indexedDB.deleteDatabase(d.name!);
        req.onsuccess = req.onerror = req.onblocked = () => res();
      }) : Promise.resolve()));
      cleared += dbs.length;
    } catch { /* ignore */ }
    try {
      if (typeof caches !== 'undefined') {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
        cleared += keys.length;
      }
    } catch { /* ignore */ }
    try {
      const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
      await Promise.all(regs.map((r) => r.unregister()));
      cleared += regs.length;
    } catch { /* ignore */ }

    await load();
    status.textContent = `${tr('Хранилище очищено', 'All site storage wiped')} (${cleared})`;
  });

  load();
  onPermsChanged(list, () => load());

  ctx.body.append(
    segmented<StorageTab>([['cookies', 'Cookies'], ['local', 'Local'], ['session', 'Session'], ['idb', 'IDB']], tab, (v) => {
      tab = v;
      showAdd = false;
      renderAdd();
      load();
    }),
    search,
    addWrap,
    list,
    switchRow(tr('Маскировать секреты при экспорте', 'Redact secrets on export'), redactExport, (on) => { redactExport = on; }),
    h('div', { class: 'btnrow' }, addBtn, exportBtn, importBtn, button(tr('Обновить', 'Refresh'), () => load(), { icon: 'refresh' })),
    h('div', { class: 'btnrow' }, nukeBtn),
    importInp,
    moreBox,
    status,
    h('p', { class: 'note', style: 'margin:0' }, tr('Нажми на значение, чтобы изменить. Токены JWT можно развернуть кнопкой JWT.', 'Click a value to edit. Click JWT on token values to inspect.')),
  );
}
