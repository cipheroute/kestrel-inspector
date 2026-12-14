// Background script. It never makes network requests. Its jobs:
// 1) inject the panel into the current tab when the user clicks the toolbar icon
//    (or presses the shortcut) — this is what grants the temporary activeTab access;
// 2) do things content scripts are not allowed to do: screenshots, inserting CSS past the
//    page's CSP, reading page globals, cookies, downloads, small windows;
// 3) re-apply per-site settings (dark mode, custom CSS/JS) on sites where the user allowed it.

const CONTENT_FILES = [
  'js/content/i18n.js',
  'js/content/icons.js',
  'js/content/styles.js',
  'js/content/store.js',
  'js/content/dom.js',
  'js/content/probe.js',
  'js/content/qr.js',
  'js/content/tools/css.js',
  'js/content/tools/pipette.js',
  'js/content/tools/ruler.js',
  'js/content/tools/fonts.js',
  'js/content/tools/stack.js',
  'js/content/tools/seo.js',
  'js/content/tools/device.js',
  'js/content/tools/edit.js',
  'js/content/tools/dark.js',
  'js/content/tools/inject.js',
  'js/content/tools/outline.js',
  'js/content/tools/shot.js',
  'js/content/tools/images.js',
  'js/content/tools/cookies.js',
  'js/content/tools/json.js',
  'js/content/tools/tokens.js',
  'js/content/tools/anim.js',
  'js/content/tools/mockup.js',
  'js/content/tools/registry.js',
  'js/content/panel.js',
  'js/content/main.js',
];

interface DarkOpts { mode?: 'filter' | 'scheme'; brightness?: number; contrast?: number; sepia?: number; }

// autoDark / autoInject: the user agreed to that tool running by itself on this site.
// Site access alone is not enough — it may have been granted for cookies.
interface SiteConfig { dark?: boolean; darkOpts?: DarkOpts; css?: string; js?: string; jsOn?: boolean; autoDark?: boolean; autoInject?: boolean; }

const appliedDarkCss = new Map<number, string>();

function buildDarkCss(opts?: DarkOpts): string {
  if (opts?.mode === 'scheme') {
    return `:root{color-scheme:dark!important}
html,body{background:#121316!important;color:#e6e7eb!important}
body *:not(img):not(video):not(picture):not(canvas):not(svg):not(iframe){border-color:rgba(255,255,255,.14)!important}
a{color:#8ab4f8!important}
input,textarea,select,button{background-color:#1e2026!important;color:#e6e7eb!important}`;
  }
  const br = Math.max(60, Math.min(130, opts?.brightness ?? 96));
  const ct = Math.max(70, Math.min(140, opts?.contrast ?? 100));
  const sp = Math.max(0, Math.min(50, opts?.sepia ?? 0));
  return `html{filter:invert(.92) hue-rotate(180deg) brightness(${br}%) contrast(${ct}%) sepia(${sp}%)!important;background:#fff!important}
img,video,picture,canvas,iframe,embed,object,svg image,[style*="background-image"]{filter:invert(1) hue-rotate(180deg)!important}
img img,picture img,[style*="background-image"] img{filter:none!important}`;
}

function fontCss(): string {
  const url = chrome.runtime.getURL('fonts/Unbounded.ttf');
  return `@font-face{font-family:"InspectorDisplay";src:url("${url}") format("truetype");font-weight:200 900;font-display:swap}`;
}

async function togglePanel(tabId: number): Promise<void> {
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => (globalThis as { __inspectorLoaded?: boolean }).__inspectorLoaded === true,
  });
  if (probe?.result) {
    await chrome.tabs.sendMessage(tabId, { type: 'toggle' });
    return;
  }
  // Fonts are declared on the page document so the closed shadow root can use them.
  await chrome.scripting.insertCSS({ target: { tabId }, css: fontCss() });
  await chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_FILES });
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  togglePanel(tab.id).catch((err) => {
    // Pages like about:*, the add-ons store or the new tab page do not allow extensions.
    console.warn('[inspector] cannot open on this page:', err);
  });
});

// ---------- per-site settings ----------

async function siteConfig(host: string): Promise<SiteConfig> {
  const { sites } = await chrome.storage.local.get('sites') as { sites?: Record<string, SiteConfig> };
  return sites?.[host] ?? {};
}

function hostPattern(host: string): string {
  return `*://${host}/*`;
}

// Register (or remove) the tiny runner that re-applies a site's settings on every visit.
// It only exists for sites the user explicitly allowed.
async function syncSite(host: string): Promise<boolean> {
  const id = `site-${host}`;
  try { await chrome.scripting.unregisterContentScripts({ ids: [id] }); } catch { /* not registered */ }
  const cfg = await siteConfig(host);
  const needed = !!((cfg.dark && cfg.autoDark) || ((cfg.css || (cfg.js && cfg.jsOn)) && cfg.autoInject));
  const granted = await chrome.permissions.contains({ origins: [hostPattern(host)] });
  if (!needed || !granted) return false;
  await chrome.scripting.registerContentScripts([{ id, matches: [hostPattern(host)], js: ['js/site-runner.js'], runAt: 'document_start' }]);
  return true;
}

const OUTLINE_CSS = `*{outline:1px solid rgba(91,124,255,.55)!important;outline-offset:-1px!important}`;

async function setDarkForTab(tabId: number, on: boolean, opts?: DarkOpts, frameId?: number): Promise<void> {
  const target = frameId != null ? { tabId, frameIds: [frameId] } : { tabId };
  const sKey = `darkCss_${tabId}`;
  let prev = appliedDarkCss.get(tabId);
  if (!prev) {
    try {
      const stored = await chrome.storage.session?.get(sKey);
      if (typeof stored?.[sKey] === 'string') prev = stored[sKey];
    } catch { /* session storage unavailable */ }
  }
  if (prev) {
    await chrome.scripting.removeCSS({ target, css: prev }).catch(() => {});
    appliedDarkCss.delete(tabId);
    try { await chrome.storage.session?.remove(sKey); } catch { /* ignore */ }
  } else if (!on) {
    // Defensive cleanup if MV3 service worker restarted and lost in-memory state.
    for (const candidate of [buildDarkCss(opts), buildDarkCss(), buildDarkCss({ mode: 'scheme' })]) {
      await chrome.scripting.removeCSS({ target, css: candidate }).catch(() => {});
    }
  }
  if (on) {
    const css = buildDarkCss(opts);
    await chrome.scripting.insertCSS({ target, css });
    appliedDarkCss.set(tabId, css);
    try { await chrome.storage.session?.set({ [sKey]: css }); } catch { /* ignore */ }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  appliedDarkCss.delete(tabId);
  try { chrome.storage.session?.remove(`darkCss_${tabId}`).catch(() => {}); } catch { /* ignore */ }
});

async function applySite(tabId: number, frameId: number, host: string): Promise<void> {
  const cfg = await siteConfig(host);
  const target = { tabId, frameIds: [frameId] };
  if (cfg.dark && cfg.autoDark) await setDarkForTab(tabId, true, cfg.darkOpts, frameId);
  if (cfg.css && cfg.autoInject) await chrome.scripting.insertCSS({ target, css: cfg.css });
  if (cfg.js && cfg.jsOn && cfg.autoInject) await runPageScript(tabId, cfg.js, true);
}

// Runs user code in the page itself. The page's own CSP still applies, as it should.
async function runPageScript(tabId: number, code: string, waitDom = false): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    args: [code, waitDom],
    func: (src: string, deferDom: boolean) => {
      const run = () => {
        const s = document.createElement('script');
        s.textContent = src;
        (document.head || document.documentElement).append(s);
        s.remove();
      };
      if (deferDom && document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', run, { once: true });
      } else {
        run();
      }
    },
  });
}

// Looks for well-known globals & fiber/internals in the page's own JavaScript world. Must be self-contained.
function detectGlobals(): [string, string | null, string][] {
  const w = window as unknown as Record<string, any>;
  const found: [string, string | null, string][] = [];
  const seen = new Set<string>();
  const add = (name: string, ok: unknown, version?: unknown, evidence = 'global') => {
    if (!ok || seen.has(name)) return;
    seen.add(name);
    const v = typeof version === 'string' || typeof version === 'number' ? String(version) : null;
    found.push([name, v, evidence]);
  };

  // DOM internals & Fiber scan (catches prod builds where globals are stripped)
  let reactFiber = false;
  let vueAppVer: string | null = null;
  let vueFound = false;
  let ngCtx = false;
  let alpineStack = false;
  try {
    const roots: Element[] = [];
    for (const sel of ['#root', '#app', '#__next', '#___gatsby', 'main']) {
      const el = document.querySelector(sel);
      if (el) roots.push(el);
    }
    if (document.body) {
      roots.push(document.body);
      const children = document.body.querySelectorAll('*');
      for (let i = 0; i < Math.min(children.length, 80); i++) roots.push(children[i]);
    }
    for (const el of roots) {
      const anyEl = el as unknown as Record<string, any>;
      if (!vueFound && anyEl.__vue_app__) {
        vueFound = true;
        vueAppVer = anyEl.__vue_app__?.version ?? null;
      }
      if (!vueFound && anyEl.__vue__) vueFound = true;
      if (!ngCtx && anyEl.__ngContext__) ngCtx = true;
      if (!alpineStack && anyEl._x_dataStack) alpineStack = true;
      if (!reactFiber) {
        const keys = Object.keys(el);
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$') || k.startsWith('__reactProps$')) {
            reactFiber = true;
            break;
          }
        }
      }
      if (reactFiber && vueFound && ngCtx && alpineStack) break;
    }
  } catch { /* ignore */ }

  try {
    const hook = w.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const renderer = hook?.renderers && [...hook.renderers.values()][0];
    add('React', w.React || renderer || reactFiber, w.React?.version ?? renderer?.version, reactFiber ? 'Fiber' : 'DevTools/global');
  } catch {
    add('React', reactFiber, null, 'Fiber');
  }
  add('Next.js', w.__NEXT_DATA__ || w.next || Array.isArray(w.__next_f), w.next?.version, Array.isArray(w.__next_f) ? 'RSC' : 'global');
  add('Nuxt', w.__NUXT__ || w.$nuxt || w.__nuxt, w.__NUXT__?.config?.app?.buildId ? null : null, 'global');
  add('Vue', w.Vue || w.__VUE__ || vueFound, w.Vue?.version ?? vueAppVer, vueFound ? '__vue_app__' : 'global');
  add('Angular', w.ng || w.getAllAngularRootElements || ngCtx, null, ngCtx ? '__ngContext__' : 'global');
  add('SvelteKit', Object.keys(w).some((k) => k.startsWith('__sveltekit')), null, 'global');
  add('SolidJS', w._$HY, null, 'hydration');
  add('Preact', w.__PREACT_DEVTOOLS__, null, 'global');
  add('Gatsby', w.___gatsby, null, 'global');
  add('Remix', w.__remixContext, null, 'global');
  add('Alpine.js', w.Alpine || alpineStack, w.Alpine?.version, alpineStack ? '_x_dataStack' : 'global');
  add('htmx', w.htmx, w.htmx?.version);
  add('Turbo', w.Turbo, null, 'global');
  add('Livewire', w.Livewire, null, 'global');
  add('Ember', w.Ember, w.Ember?.VERSION);
  add('Backbone', w.Backbone, w.Backbone?.VERSION);

  // Bundlers
  const wpKey = Object.keys(w).find((k) => k.startsWith('webpackChunk') || k === 'webpackJsonp' || k === '__webpack_require__');
  add('Webpack', wpKey, null, wpKey || 'chunk');
  add('Turbopack', w.__turbopack_modules__ || w.TURBOPACK, null, 'runtime');
  add('Vite', w.__vite_plugin_react_preamble_installed__ || w.__vite_is_modern_browser, null, 'runtime');
  add('Parcel', w.parcelRequire, null, 'runtime');

  // Libraries & Visualization
  add('jQuery', w.jQuery?.fn?.jquery, w.jQuery?.fn?.jquery);
  add('Lodash', w._?.VERSION && w._?.chunk, w._?.VERSION);
  add('Three.js', w.THREE, w.THREE?.REVISION);
  add('PixiJS', w.PIXI, w.PIXI?.VERSION);
  add('GSAP', w.gsap, w.gsap?.version);
  add('Swiper', w.Swiper, w.Swiper?.version);
  add('Chart.js', w.Chart, w.Chart?.version);
  add('D3.js', w.d3, w.d3?.version);
  add('ECharts', w.echarts, w.echarts?.version);
  add('Leaflet', w.L?.map, w.L?.version);
  add('Mapbox GL', w.mapboxgl, w.mapboxgl?.version);
  add('Yandex Maps', w.ymaps || w.ymaps3);
  add('Bootstrap', w.bootstrap, w.bootstrap?.Tooltip?.VERSION);
  add('Socket.IO', w.io?.Socket);
  add('Monaco Editor', w.monaco);
  add('Redux', w.__REDUX_DEVTOOLS_EXTENSION__, null, 'DevTools');

  // Analytics & Monitoring
  add('Google Analytics', w.gtag || w.ga || w.GoogleAnalyticsObject);
  add('Google Tag Manager', w.google_tag_manager);
  add('Yandex Metrica', w.ym || w.Ya?.Metrika2);
  add('Meta Pixel', w.fbq);
  add('TikTok Pixel', w.ttq);
  add('VK Pixel', w.VK?.Retargeting);
  add('PostHog', w.posthog, w.posthog?.LIB_VERSION);
  add('Amplitude', w.amplitude);
  add('Mixpanel', w.mixpanel);
  add('Microsoft Clarity', w.clarity);
  add('Hotjar', w.hj);
  add('Sentry', w.__SENTRY__ || w.Sentry);
  add('Datadog RUM', w.DD_RUM);
  add('Matomo', w._paq);

  // Services, Auth, CMS, Security
  add('Stripe', w.Stripe);
  add('Paddle', w.Paddle);
  add('Clerk', w.Clerk);
  add('Firebase', w.firebase, w.firebase?.SDK_VERSION);
  add('Shopify', w.Shopify);
  add('WordPress', w.wp);
  add('1C-Bitrix', w.BX);
  add('Webflow', w.Webflow);
  add('Wix', w.wixBiSession);
  add('Squarespace', w.Static?.SQUARESPACE_CONTEXT);
  add('Drupal', w.Drupal);
  add('reCAPTCHA', w.grecaptcha);
  add('Cloudflare Turnstile', w.turnstile);
  add('Intercom', w.Intercom);
  add('Crisp', w.$crisp);
  add('JivoChat', w.jivo_api);
  add('Zendesk', w.zE);
  add('Tilda', w.tildaForm || w.t_onReady);

  // Web platform capabilities
  try { add('Service Worker', !!navigator.serviceWorker?.controller, null, 'navigator'); } catch { /* ignore */ }
  try { add('WebAssembly', typeof WebAssembly === 'object', null, 'API'); } catch { /* ignore */ }

  return found;
}

// ---------- messages from the panel ----------

type Reply = (value: unknown) => void;

function handle(msg: any, sender: chrome.runtime.MessageSender): Promise<unknown> | null {
  const tabId = sender.tab?.id;
  switch (msg?.type) {
    case 'capture':
      if (sender.tab?.windowId == null) return null;
      return chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' })
        .then((url) => ({ ok: true, url }), (err) => ({ ok: false, error: String(err) }));
    case 'insertCss':
      return tabId == null ? null : chrome.scripting.insertCSS({ target: { tabId }, css: msg.css }).then(() => true);
    case 'removeCss':
      return tabId == null ? null : chrome.scripting.removeCSS({ target: { tabId }, css: msg.css }).then(() => true);
    case 'dark':
      if (tabId == null) return null;
      return setDarkForTab(tabId, !!msg.on, msg.opts).then(() => true);
    case 'outline':
      if (tabId == null) return null;
      return (msg.on ? chrome.scripting.insertCSS({ target: { tabId }, css: OUTLINE_CSS }) : chrome.scripting.removeCSS({ target: { tabId }, css: OUTLINE_CSS })).then(() => true);
    case 'runJs':
      return tabId == null ? null : runPageScript(tabId, msg.code).then(() => ({ ok: true }), (err) => ({ ok: false, error: String(err) }));
    case 'globals':
      if (tabId == null) return null;
      return chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: detectGlobals })
        .then(([r]) => r?.result ?? [], () => []);
    case 'hasPerm':
      return chrome.permissions.contains({ permissions: msg.permissions ?? [], origins: msg.origins ?? [] });
    case 'permsList':
      return chrome.permissions.getAll();
    case 'revoke':
      return chrome.permissions.remove({ permissions: msg.permissions ?? [], origins: msg.origins ?? [] })
        .then(async (ok) => {
          for (const o of msg.origins ?? []) {
            const host = String(o).replace(/^\*:\/\//, '').replace(/\/\*$/, '');
            await syncSite(host);
          }
          return ok;
        });
    case 'openPermit': {
      const q = new URLSearchParams({ tool: msg.tool, perms: (msg.permissions ?? []).join(','), host: msg.host ?? '' });
      return chrome.windows.create({ url: chrome.runtime.getURL(`permit.html?${q}`), type: 'popup', width: 460, height: 420 }).then(() => true);
    }
    case 'siteSync':
      return syncSite(msg.host).then((r) => { broadcastPerms(); return r; });
    case 'siteApply': {
      if (tabId == null || !sender.url) return null;
      return applySite(tabId, sender.frameId ?? 0, new URL(sender.url).hostname).then(() => true);
    }
    case 'cookiesGet':
      return chrome.cookies.getAll({ url: msg.url });
    case 'cookiesSet':
      return chrome.cookies.set(msg.cookie);
    case 'cookiesRemove':
      return chrome.cookies.remove({ url: msg.url, name: msg.name });
    case 'download':
      return Promise.all((msg.urls as string[]).map((url) => chrome.downloads.download({ url }).catch(() => null))).then(() => true);
    case 'deviceWindow':
      // Rough window frame; the page area ends up close to the requested size.
      return chrome.windows.create({ url: msg.url, type: 'popup', width: msg.w + 16, height: msg.h + 88 }).then(() => true);
    default:
      return null;
  }
}

// Tell open panels that permissions changed, so "Allow" boxes update without reopening the tool.
async function broadcastPerms(): Promise<void> {
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'permsChanged' }).catch(() => { /* no panel in this tab */ });
  }
}
chrome.permissions.onAdded.addListener(() => { broadcastPerms(); });
chrome.permissions.onRemoved.addListener(() => { broadcastPerms(); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse: Reply) => {
  const p = handle(msg, sender);
  if (!p) return false;
  p.then(sendResponse, (err) => sendResponse({ ok: false, error: String(err) }));
  return true;
});
