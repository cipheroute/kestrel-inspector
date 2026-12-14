// Site stack: aggressive 5-layer local fingerprint (MAIN-world globals/fibers, Shadow DOM,
// CSSOM design tokens, Performance Resource/Server-Timing, and passive cookie names). Zero network requests.

type StackCat = 'framework' | 'cms' | 'ui' | 'build' | 'infra' | 'backend' | 'analytics' | 'security' | 'fonts';

const STACK_CAT_NAMES: Record<StackCat, [string, string]> = {
  framework: ['Фреймворки', 'Frameworks'],
  cms: ['CMS и конструкторы', 'CMS & site builders'],
  ui: ['UI и библиотеки', 'UI & libraries'],
  build: ['Сборка и рантайм', 'Build & runtime'],
  infra: ['Инфра, CDN и сеть', 'Infra, CDN & network'],
  backend: ['Бэкенд и платформа', 'Backend & platform'],
  analytics: ['Аналитика и трекинг', 'Analytics & tracking'],
  security: ['Безопасность и сервисы', 'Security & services'],
  fonts: ['Шрифты и иконки', 'Fonts & icons'],
};

const GLOBAL_CATS: Record<string, StackCat> = {
  'React': 'framework', 'Next.js': 'framework', 'Nuxt': 'framework', 'Vue': 'framework', 'Angular': 'framework',
  'SvelteKit': 'framework', 'SolidJS': 'framework', 'Preact': 'framework', 'Gatsby': 'framework', 'Remix': 'framework',
  'Alpine.js': 'framework', 'htmx': 'framework', 'Turbo': 'framework', 'Livewire': 'framework', 'Ember': 'framework', 'Backbone': 'framework',
  'Webpack': 'build', 'Turbopack': 'build', 'Vite': 'build', 'Parcel': 'build', 'Service Worker': 'build', 'WebAssembly': 'build',
  'jQuery': 'ui', 'Lodash': 'ui', 'Three.js': 'ui', 'PixiJS': 'ui', 'GSAP': 'ui', 'Swiper': 'ui',
  'Chart.js': 'ui', 'D3.js': 'ui', 'ECharts': 'ui', 'Leaflet': 'ui', 'Mapbox GL': 'ui', 'Yandex Maps': 'ui',
  'Bootstrap': 'ui', 'Socket.IO': 'ui', 'Monaco Editor': 'ui', 'Redux': 'ui',
  'Google Analytics': 'analytics', 'Google Tag Manager': 'analytics', 'Yandex Metrica': 'analytics', 'Meta Pixel': 'analytics',
  'TikTok Pixel': 'analytics', 'VK Pixel': 'analytics', 'PostHog': 'analytics', 'Amplitude': 'analytics', 'Mixpanel': 'analytics',
  'Microsoft Clarity': 'analytics', 'Hotjar': 'analytics', 'Sentry': 'analytics', 'Datadog RUM': 'analytics', 'Matomo': 'analytics',
  'Stripe': 'security', 'Paddle': 'security', 'Clerk': 'security', 'Firebase': 'backend',
  'reCAPTCHA': 'security', 'Cloudflare Turnstile': 'security', 'Intercom': 'security', 'Crisp': 'security', 'JivoChat': 'security', 'Zendesk': 'security',
  'Shopify': 'cms', 'WordPress': 'cms', '1C-Bitrix': 'cms', 'Webflow': 'cms', 'Wix': 'cms', 'Squarespace': 'cms', 'Drupal': 'cms', 'Tilda': 'cms',
};

interface StackHit {
  cat: StackCat;
  version: string | null;
  evidence: Set<string>;
}

function addStackHit(map: Map<string, StackHit>, name: string, cat: StackCat, evidence: string, version: string | null = null): void {
  const prev = map.get(name);
  if (prev) {
    prev.evidence.add(evidence);
    if (!prev.version && version) prev.version = version;
    return;
  }
  map.set(name, { cat, version, evidence: new Set([evidence]) });
}

function detectDomLayer(map: Map<string, StackHit>): void {
  const html = document.documentElement;
  const scripts = Array.from(document.scripts).map((s) => s.src).filter(Boolean).join('\n');
  const links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[href]')).map((l) => l.href).join('\n');
  const generator = document.querySelector<HTMLMetaElement>('meta[name="generator" i]')?.content ?? '';
  const gen = (re: RegExp) => generator.match(re);
  const assets = `${scripts}\n${links}`;

  if (/wp-content|wp-includes/i.test(assets) || gen(/WordPress/i)) addStackHit(map, 'WordPress', 'cms', 'DOM/meta', gen(/WordPress ([\d.]+)/i)?.[1] ?? null);
  if (gen(/Joomla/i)) addStackHit(map, 'Joomla', 'cms', 'meta');
  if (gen(/Ghost/i)) addStackHit(map, 'Ghost', 'cms', 'meta', gen(/Ghost ([\d.]+)/i)?.[1] ?? null);
  if (gen(/Hugo/i)) addStackHit(map, 'Hugo', 'build', 'meta', gen(/Hugo ([\d.]+)/i)?.[1] ?? null);
  if (gen(/Docusaurus/i)) addStackHit(map, 'Docusaurus', 'build', 'meta');
  if (document.querySelector('astro-island') || gen(/Astro/i)) addStackHit(map, 'Astro', 'framework', 'astro-island', gen(/Astro v?([\d.]+)/i)?.[1] ?? null);
  if (document.querySelector('[q\\:container]')) addStackHit(map, 'Qwik', 'framework', 'q:container');
  if (html.hasAttribute('data-wf-site')) addStackHit(map, 'Webflow', 'cms', 'data-wf-site');
  if (/tildacdn|tilda\.ws/i.test(assets)) addStackHit(map, 'Tilda', 'cms', 'assets');
  if (/\/bitrix\//i.test(assets)) addStackHit(map, '1C-Bitrix', 'cms', 'assets');
  if (/cdn\.shopify\.com/i.test(assets)) addStackHit(map, 'Shopify', 'cms', 'assets');
  if (/static\.parastorage\.com|wixstatic/i.test(assets)) addStackHit(map, 'Wix', 'cms', 'assets');
  if (/framerusercontent|framer\.com\/m\//i.test(assets) || gen(/Framer/i)) addStackHit(map, 'Framer', 'cms', 'assets');
  if (/squarespace/i.test(assets)) addStackHit(map, 'Squarespace', 'cms', 'assets');

  const ngEl = document.querySelector('[ng-version]');
  if (ngEl) addStackHit(map, 'Angular', 'framework', 'ng-version', ngEl.getAttribute('ng-version'));
  if (document.getElementById('__NEXT_DATA__') || /\/_next\//.test(assets)) addStackHit(map, 'Next.js', 'framework', 'DOM');
  if (document.getElementById('__nuxt') || /\/_nuxt\//.test(assets)) addStackHit(map, 'Nuxt', 'framework', 'DOM');
  if (document.getElementById('___gatsby')) addStackHit(map, 'Gatsby', 'framework', 'DOM');
  if (document.querySelector('script[type="module"][src*="/assets/"]')) addStackHit(map, 'Vite', 'build', 'ESM bundle');
  if (document.querySelector('style[data-emotion], [data-emotion]')) addStackHit(map, 'Emotion', 'ui', 'data-emotion');
  if (document.querySelector('style[data-styled], [data-styled]')) addStackHit(map, 'Styled Components', 'ui', 'data-styled');

  let webComponents = 0;
  walkElements(document.documentElement, (el) => {
    if (el.tagName.includes('-') && el.shadowRoot) webComponents++;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls) {
      if (cls.includes('svelte-')) addStackHit(map, 'Svelte', 'framework', 'svelte-*');
      if (/\bMui[A-Z]/.test(cls)) addStackHit(map, 'MUI (Material UI)', 'ui', 'Mui*');
      if (/\bant-[a-z]/.test(cls)) addStackHit(map, 'Ant Design', 'ui', 'ant-*');
      if (/\bchakra-[a-z]/.test(cls)) addStackHit(map, 'Chakra UI', 'ui', 'chakra-*');
      if (/\bmantine-[a-z]/.test(cls)) addStackHit(map, 'Mantine', 'ui', 'mantine-*');
      if (/\bv-application\b/.test(cls)) addStackHit(map, 'Vuetify', 'ui', 'v-application');
      if (/\btw-/.test(cls)) addStackHit(map, 'Tailwind CSS', 'ui', 'tw-*');
      if (/\bfa[srldb]?\s+fa-|\bfa-solid\b/.test(cls)) addStackHit(map, 'Font Awesome', 'fonts', '.fa-*');
    }
    for (const attr of Array.from(el.attributes)) {
      const n = attr.name;
      if (n.startsWith('data-v-')) addStackHit(map, 'Vue', 'framework', 'scoped CSS');
      else if (n.startsWith('_ngcontent-') || n.startsWith('_nghost-')) addStackHit(map, 'Angular', 'framework', '_ngcontent');
      else if (n.startsWith('data-radix-')) addStackHit(map, 'Radix UI', 'ui', 'data-radix-*');
      else if (n === 'data-slot') addStackHit(map, 'shadcn/ui', 'ui', 'data-slot');
      else if (n.startsWith('data-astro-')) addStackHit(map, 'Astro', 'framework', 'data-astro-*');
      else if (n.startsWith('data-sveltekit-')) addStackHit(map, 'SvelteKit', 'framework', 'data-sveltekit-*');
      else if (n === 'x-data') addStackHit(map, 'Alpine.js', 'framework', 'x-data');
      else if (n === 'hx-get' || n === 'hx-post') addStackHit(map, 'htmx', 'framework', 'hx-*');
      else if (n.startsWith('data-framer-')) addStackHit(map, 'Framer', 'cms', 'data-framer-*');
    }
  }, 3500);
  if (webComponents > 0) addStackHit(map, 'Web Components', 'framework', `${webComponents} ShadowRoot`);
}

function detectCssomLayer(map: Map<string, StackHit>): void {
  const rootCs = getComputedStyle(document.documentElement);
  const bodyCs = document.body ? getComputedStyle(document.body) : rootCs;
  if (rootCs.getPropertyValue('--tw-ring-offset-width') || bodyCs.getPropertyValue('--tw-translate-x') || rootCs.getPropertyValue('--tw-border-style')) {
    addStackHit(map, 'Tailwind CSS', 'ui', 'CSSOM --tw-*');
  }
  if (rootCs.getPropertyValue('--bs-body-bg') || rootCs.getPropertyValue('--bs-primary')) {
    addStackHit(map, 'Bootstrap', 'ui', 'CSSOM --bs-*');
  }
  if (rootCs.getPropertyValue('--mantine-color-body')) addStackHit(map, 'Mantine', 'ui', 'CSSOM');
  if (rootCs.getPropertyValue('--chakra-colors-white')) addStackHit(map, 'Chakra UI', 'ui', 'CSSOM');

  let checked = 0;
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (let i = 0; i < rules.length && checked < 400; i++, checked++) {
      const txt = rules[i].cssText;
      if (txt.includes('--tw-')) { addStackHit(map, 'Tailwind CSS', 'ui', 'CSSRule --tw-*'); break; }
      if (txt.includes('--bs-')) { addStackHit(map, 'Bootstrap', 'ui', 'CSSRule --bs-*'); break; }
    }
  }
}

function detectPerfLayer(map: Map<string, StackHit>): { proto: string; resCount: number; totalBytes: number } {
  const nav = getPerfNavigation();
  const res = getPerfResources();
  const protoRaw = nav?.nextHopProtocol || '';
  const proto = protoRaw === 'h3' || protoRaw.startsWith('h3-') ? 'HTTP/3 (QUIC)' : protoRaw === 'h2' ? 'HTTP/2' : protoRaw || 'HTTP';
  if (protoRaw) addStackHit(map, proto, 'infra', 'NavigationTiming');

  for (const st of nav?.serverTiming ?? []) {
    const s = `${st.name} ${st.description}`.toLowerCase();
    if (s.includes('cf-') || s.includes('cloudflare')) addStackHit(map, 'Cloudflare', 'infra', 'Server-Timing');
    if (s.includes('vercel')) addStackHit(map, 'Vercel', 'infra', 'Server-Timing');
    if (s.includes('fastly')) addStackHit(map, 'Fastly', 'infra', 'Server-Timing');
    if (s.includes('varnish')) addStackHit(map, 'Varnish', 'infra', 'Server-Timing');
    if (s.includes('next')) addStackHit(map, 'Next.js', 'framework', 'Server-Timing');
  }

  let totalBytes = nav?.transferSize ?? 0;
  const urlSigs: [RegExp, string, StackCat][] = [
    [/\/_next\/static\//, 'Next.js', 'framework'],
    [/\/_nuxt\//, 'Nuxt', 'framework'],
    [/\/_app\/immutable\//, 'SvelteKit', 'framework'],
    [/\/_vercel\//, 'Vercel', 'infra'],
    [/\/cdn-cgi\/|cloudflareinsights\.com|challenges\.cloudflare\.com/, 'Cloudflare', 'infra'],
    [/\.cloudfront\.net/, 'AWS CloudFront', 'infra'],
    [/\.fastly\.net|fastly/, 'Fastly', 'infra'],
    [/\.akamaized\.net|akamai/, 'Akamai', 'infra'],
    [/\.b-cdn\.net|bunnycdn/, 'Bunny CDN', 'infra'],
    [/netlify/, 'Netlify', 'infra'],
    [/google-analytics\.com|analytics\.google\.com\/g\/collect/, 'Google Analytics', 'analytics'],
    [/googletagmanager\.com/, 'Google Tag Manager', 'analytics'],
    [/mc\.yandex\.ru/, 'Yandex Metrica', 'analytics'],
    [/plausible\.io/, 'Plausible', 'analytics'],
    [/posthog\.com/, 'PostHog', 'analytics'],
    [/clarity\.ms/, 'Microsoft Clarity', 'analytics'],
    [/amplitude\.com/, 'Amplitude', 'analytics'],
    [/mixpanel\.com/, 'Mixpanel', 'analytics'],
    [/sentry\.io|ingest\.sentry/, 'Sentry', 'analytics'],
    [/datadoghq/, 'Datadog RUM', 'analytics'],
    [/js\.stripe\.com/, 'Stripe', 'security'],
    [/yookassa\.ru|yoomoney/, 'YooKassa', 'security'],
    [/cloudpayments/, 'CloudPayments', 'security'],
    [/paddle\.com/, 'Paddle', 'security'],
    [/recaptcha/, 'reCAPTCHA', 'security'],
    [/hcaptcha\.com/, 'hCaptcha', 'security'],
    [/supabase\.co/, 'Supabase', 'backend'],
    [/firebase(io|app|storage)/, 'Firebase', 'backend'],
    [/fonts\.googleapis\.com|fonts\.gstatic\.com/, 'Google Fonts', 'fonts'],
    [/use\.typekit\.net/, 'Adobe Fonts', 'fonts'],
    [/font-?awesome|fontawesome/, 'Font Awesome', 'fonts'],
    [/cdn\.jsdelivr\.net/, 'jsDelivr', 'infra'],
    [/cdnjs\.cloudflare\.com/, 'cdnjs', 'infra'],
    [/unpkg\.com/, 'unpkg', 'infra'],
    [/esm\.sh/, 'esm.sh', 'infra'],
  ];

  for (const r of res) {
    totalBytes += r.transferSize || 0;
    for (const [re, name, cat] of urlSigs) {
      if (re.test(r.name)) addStackHit(map, name, cat, 'ResourceTiming');
    }
  }
  return { proto, resCount: res.length, totalBytes };
}

function detectCookieLayer(map: Map<string, StackHit>): void {
  const raw = document.cookie;
  if (!raw) return;
  const names = raw.split(';').map((p) => p.split('=')[0].trim());
  const sigs: [RegExp, string, StackCat][] = [
    [/^PHPSESSID$/i, 'PHP', 'backend'],
    [/^JSESSIONID$/i, 'Java (Servlet/Spring)', 'backend'],
    [/^(ASP\.NET_SessionId|\.AspNetCore\.)/i, 'ASP.NET', 'backend'],
    [/^csrftoken$/i, 'Django', 'backend'],
    [/^laravel_session$/i, 'Laravel', 'backend'],
    [/^_rails_session$/i, 'Ruby on Rails', 'backend'],
    [/^BITRIX_SM_/i, '1C-Bitrix', 'cms'],
    [/^(wordpress_|wp-settings)/i, 'WordPress', 'cms'],
    [/^(__cf_bm|cf_clearance)$/i, 'Cloudflare', 'infra'],
    [/^_ym_uid$/i, 'Yandex Metrica', 'analytics'],
    [/^_ga$/i, 'Google Analytics', 'analytics'],
  ];
  for (const name of names) {
    for (const [re, tech, cat] of sigs) {
      if (re.test(name)) addStackHit(map, tech, cat, `cookie ${name}`);
    }
  }
}

function mountStack(ctx: ToolCtx): void {
  ctx.body.append(h('p', { class: 'muted' }, tr('Сканирую DOM, CSSOM, Fiber и Performance…', 'Scanning DOM, CSSOM, Fiber & Performance…')));
  bg<[string, string | null, string][]>({ type: 'globals' }).catch(() => []).then((globals) => {
    const all = new Map<string, StackHit>();
    for (const [name, version, ev] of globals ?? []) {
      addStackHit(all, name, GLOBAL_CATS[name] ?? 'ui', ev || 'MAIN', version);
    }
    detectDomLayer(all);
    detectCssomLayer(all);
    const perf = detectPerfLayer(all);
    detectCookieLayer(all);

    clear(ctx.body);
    ctx.body.append(
      h('div', { class: 'kv' },
        h('span', null, `${perf.proto} · ${perf.resCount} ${tr('ресурсов', 'resources')}`),
        h('b', null, `${all.size} ${tr('техн.', 'tech')} · ${formatBytes(perf.totalBytes)}`)),
    );

    if (!all.size) {
      ctx.body.append(h('p', { class: 'muted' }, tr('Ничего знакомого не нашлось. Возможно, сайт сделан вручную.', 'Nothing familiar found. The site may be hand-made.')));
    }

    const reportLines: string[] = [`# ${location.hostname} (${perf.proto}, ${perf.resCount} resources, ${formatBytes(perf.totalBytes)})`];
    for (const cat of Object.keys(STACK_CAT_NAMES) as StackCat[]) {
      const items = [...all.entries()].filter(([, v]) => v.cat === cat).sort(([a], [b]) => a.localeCompare(b));
      if (!items.length) continue;
      reportLines.push(`\n## ${STACK_CAT_NAMES[cat][1]}`);
      ctx.body.append(section(STACK_CAT_NAMES[cat][currentLang === 'ru' ? 0 : 1],
        h('div', { class: 'plist' }, items.map(([name, v]) => {
          const ev = [...v.evidence].slice(0, 2).join(', ');
          reportLines.push(`- ${name}${v.version ? ` v${v.version}` : ''} [${ev}]`);
          return h('div', { class: 'prow', style: 'font-family:var(--ui);font-size:13px' },
            h('span', { style: 'display:flex;align-items:center;gap:6px;min-width:0' },
              h('span', null, name),
              v.version ? badge(`v${v.version}`, 'info') : null),
            h('span', { class: 'pk', style: 'font-family:var(--mono);font-size:11px' }, ev));
        }))));
    }

    ctx.body.append(
      h('div', { class: 'btnrow' },
        button(tr('Копировать отчёт', 'Copy report'), () => { copyText(reportLines.join('\n')); }, { icon: 'copy' })),
      h('p', { class: 'note', style: 'margin:0' }, tr(
        'Локальный анализ: MAIN-world, Shadow DOM, CSSOM, Performance API и имена кук. Без сетевых запросов.',
        'Local analysis: MAIN-world, Shadow DOM, CSSOM, Performance API & cookie names. Zero network requests.')));
  });
}
