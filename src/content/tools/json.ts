// JSON formatter + TypeScript interface generator, Encoder/Decoder (base64url-safe), JWT Inspector, and Timestamp converter.

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]));
  return v;
}

function jsonToTs(val: unknown, name = 'Root'): string {
  const defs: string[] = [];
  const cap = (s: string) => (s.replace(/[^a-zA-Z0-9]/g, '') || 'Item').replace(/^[a-z]/, (c) => c.toUpperCase());
  const infer = (v: unknown, key: string): string => {
    if (v === null) return 'null';
    if (Array.isArray(v)) {
      if (!v.length) return 'unknown[]';
      const types = [...new Set(v.map((x) => infer(x, key + 'Item')))];
      return types.length === 1 ? `${types[0]}[]` : `(${types.join(' | ')})[]`;
    }
    if (typeof v === 'object') {
      const ifaceName = cap(key);
      const lines = Object.entries(v as Record<string, unknown>).map(([k, child]) => {
        const safeKey = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
        return `  ${safeKey}: ${infer(child, k)};`;
      });
      defs.push(`interface ${ifaceName} {\n${lines.join('\n')}\n}`);
      return ifaceName;
    }
    return typeof v;
  };
  const top = infer(val, name);
  return defs.length ? defs.reverse().join('\n\n') : `type ${name} = ${top};`;
}

function b64encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function b64decode(s: string): string {
  return b64UrlDecode(s);
}

function htmlEncode(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function htmlDecode(s: string): string {
  return new DOMParser().parseFromString(`<!doctype html><body>${s}`, 'text/html').body.textContent ?? '';
}

function hexEncode(s: string): string {
  return Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexDecode(s: string): string {
  const clean = s.replace(/[^0-9a-f]/gi, '');
  return new TextDecoder().decode(Uint8Array.from(clean.match(/../g) ?? [], (x) => parseInt(x, 16)));
}

function md5(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const len = bytes.length;
  const words = new Uint32Array((((len + 8) >> 6) + 1) * 16);
  for (let i = 0; i < len; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
  words[len >> 2] |= 0x80 << ((len % 4) * 8);
  words[words.length - 2] = len * 8;
  const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < words.length; off += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c;
      c = b;
      const sum = (a + f + K[i] + words[off + g]) >>> 0;
      const s = S[(i >> 4) * 4 + (i % 4)];
      b = (b + ((sum << s) | (sum >>> (32 - s)))) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].map((n) => Array.from({ length: 4 }, (_, i) => ((n >>> (i * 8)) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

async function sha(algo: string, text: string): Promise<string> {
  const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function mountJson(ctx: ToolCtx): void {
  type JsonTab = 'json' | 'enc' | 'jwt' | 'time';
  let tab: JsonTab = 'json';
  const content = h('div', { style: 'display:flex;flex-direction:column;gap:12px' });
  const jsonArea = h('textarea', { class: 'ta tall', spellcheck: 'false', placeholder: '{"hello": "world"}' }) as HTMLTextAreaElement;
  const encIn = h('textarea', { class: 'ta', spellcheck: 'false', placeholder: tr('Текст', 'Text') }) as HTMLTextAreaElement;
  const encOut = h('textarea', { class: 'ta', spellcheck: 'false', readonly: true, placeholder: tr('Результат', 'Result') }) as HTMLTextAreaElement;
  const jwtIn = h('textarea', { class: 'ta', spellcheck: 'false', placeholder: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...' }) as HTMLTextAreaElement;
  const jwtOut = h('div', { style: 'display:flex;flex-direction:column;gap:8px' });
  const timeIn = h('input', { class: 'inp', type: 'text', value: String(Math.floor(Date.now() / 1000)), spellcheck: 'false' }) as HTMLInputElement;
  const timeOut = h('div', { class: 'plist' });
  const msg = h('p', { class: 'note', style: 'margin:0' });

  function jsonOp(op: 'format' | 'minify' | 'sort' | 'ts'): void {
    try {
      let v = JSON.parse(jsonArea.value);
      if (op === 'ts') {
        jsonArea.value = jsonToTs(v);
        msg.textContent = tr('Сгенерированы TypeScript-интерфейсы.', 'TypeScript interfaces generated.');
        return;
      }
      if (op === 'sort') v = sortKeys(v);
      jsonArea.value = op === 'minify' ? JSON.stringify(v) : JSON.stringify(v, null, 2);
      msg.textContent = `${tr('JSON валидный', 'Valid JSON')} · ${formatBytes(jsonArea.value.length)}`;
    } catch (e) {
      msg.textContent = `${tr('Ошибка', 'Error')}: ${(e as Error).message}`;
    }
  }

  function enc(fn: (s: string) => string): void {
    try { encOut.value = fn(encIn.value); msg.textContent = ''; }
    catch { msg.textContent = tr('Не получилось: проверь входные данные.', 'Failed: check the input.'); }
  }

  async function hashes(): Promise<void> {
    const s = encIn.value;
    encOut.value = [`MD5     ${md5(s)}`, `SHA-1   ${await sha('SHA-1', s)}`, `SHA-256 ${await sha('SHA-256', s)}`, `SHA-512 ${await sha('SHA-512', s)}`].join('\n');
  }

  function renderJwt(): void {
    clear(jwtOut);
    const val = jwtIn.value.trim();
    if (!val) return;
    const dec = tryParseJwt(val);
    if (!dec) {
      jwtOut.append(h('p', { class: 'note', style: 'margin:0' }, tr('Некорректный JWT (ожидается 3 части через точку).', 'Invalid JWT (expected 3 dot-separated parts).')));
      return;
    }
    const fmtTs = (sec?: number) => sec != null ? new Date(sec * 1000).toLocaleString() : '—';
    jwtOut.append(
      h('div', { class: 'kv' },
        h('span', null, `alg: ${String(dec.header.alg ?? '—')}`),
        dec.expired !== undefined ? badge(dec.expired ? tr('Истёк', 'Expired') : tr('Активен', 'Valid'), dec.expired ? 'bad' : 'ok') : badge('No exp', 'info')),
      ...(dec.exp || dec.iat ? [h('div', { class: 'plist' },
        dec.iat ? h('div', { class: 'prow' }, h('span', { class: 'pk' }, 'iat'), h('span', { class: 'pv' }, fmtTs(dec.iat))) : null,
        dec.exp ? h('div', { class: 'prow' }, h('span', { class: 'pk' }, 'exp'), h('span', { class: 'pv' }, fmtTs(dec.exp))) : null)] : []),
      h('div', { class: 'jwtbox' },
        h('div', { style: 'display:flex;justify-content:space-between;align-items:center' },
          h('b', { style: 'font-size:11.5px' }, 'Payload'),
          copyButton(() => JSON.stringify(dec.payload, null, 2), t('copy'))),
        h('pre', { class: 'jwtpre' }, JSON.stringify(dec.payload, null, 2))),
    );
  }
  jwtIn.addEventListener('input', renderJwt);

  function renderTime(): void {
    clear(timeOut);
    const raw = timeIn.value.trim();
    let d: Date;
    if (/^-?\d{1,13}$/.test(raw)) {
      const n = Number(raw);
      d = new Date(raw.length <= 10 ? n * 1000 : n);
    } else {
      d = new Date(raw);
    }
    if (isNaN(d.getTime())) {
      timeOut.append(h('div', { class: 'prow' }, h('span', { class: 'pk' }, tr('Ошибка', 'Invalid date'))));
      return;
    }
    const rows: [string, string][] = [
      ['Unix (s)', String(Math.floor(d.getTime() / 1000))],
      ['Unix (ms)', String(d.getTime())],
      ['ISO 8601', d.toISOString()],
      ['Local', d.toLocaleString()],
    ];
    for (const [k, v] of rows) {
      timeOut.append(h('div', { class: 'prow' }, h('span', { class: 'pk' }, k), h('span', { class: 'pv' }, v, copyButton(() => v, t('copy')))));
    }
  }
  timeIn.addEventListener('input', renderTime);

  function render(): void {
    clear(content);
    msg.textContent = '';
    if (tab === 'json') {
      content.append(jsonArea, h('div', { class: 'btnrow' },
        button(tr('Красиво', 'Format'), () => jsonOp('format'), { primary: true }),
        button(tr('В строку', 'Minify'), () => jsonOp('minify')),
        button(tr('Ключи', 'Sort'), () => jsonOp('sort')),
        button('→ TS', () => jsonOp('ts')),
        copyButton(() => jsonArea.value, t('copy'))));
    } else if (tab === 'enc') {
      const pair = (name: string, to: (s: string) => string, from: (s: string) => string) => h('div', { class: 'encrow' },
        h('span', null, name), button('→', () => enc(to)), button('←', () => enc(from)));
      content.append(encIn,
        h('div', { class: 'encgrid' },
          pair('Base64', b64encode, b64decode),
          pair('URL', encodeURIComponent, decodeURIComponent),
          pair('HTML', htmlEncode, htmlDecode),
          pair('Hex', hexEncode, hexDecode)),
        h('div', { class: 'btnrow' }, button(tr('Хэши', 'Hashes'), () => { hashes(); }), copyButton(() => encOut.value, t('copy'))),
        encOut,
        h('p', { class: 'note', style: 'margin:0' }, tr('→ закодировать, ← раскодировать.', '→ encode, ← decode.')));
    } else if (tab === 'jwt') {
      content.append(jwtIn, jwtOut);
      renderJwt();
    } else {
      content.append(
        h('div', { style: 'display:flex;gap:6px' }, timeIn, button(tr('Сейчас', 'Now'), () => { timeIn.value = String(Math.floor(Date.now() / 1000)); renderTime(); })),
        timeOut,
      );
      renderTime();
    }
    content.append(msg);
  }

  const pre = document.body?.children.length === 1 ? document.querySelector('body > pre') : null;
  if (pre && /^\s*[[{]/.test(pre.textContent ?? '')) jsonArea.value = pre.textContent ?? '';

  ctx.body.append(
    segmented<JsonTab>([['json', 'JSON'], ['enc', tr('Кодер', 'Encoder')], ['jwt', 'JWT'], ['time', 'Time']], tab, (v) => { tab = v; render(); }),
    content,
  );
  render();
  if (jsonArea.value) jsonOp('format');
}
