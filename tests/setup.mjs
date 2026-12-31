// Helpers shared by the tests. Only APP and STORE are specific to Hours.
import crypto from 'node:crypto';
import http from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { build } from 'esbuild';
import * as ece from 'http_ece';
import { Miniflare, Response } from 'miniflare';
import { chromium } from 'playwright';

const APP = join(import.meta.dirname, '..'), SHOTS = join(import.meta.dirname, 'shots');
export const STORE = 'hours.v1', PASSCODE = 'pässcode long', HOUR = 3600000;
export const PHONE = { width: 390, height: 760 }, SMALL_PHONE = { width: 375, height: 667 };
mkdirSync(SHOTS, { recursive: true });

// ---------- checks ----------
let failures = 0;
const pageErrors = [];
export function ok(name, passed) {
  if (!passed) failures++;
  console.log(`  ${passed ? 'ok  ' : 'FAIL'} ${name}`);
}
// Call this last. A crash before it also counts as a failure.
export function finish() {
  if (browser) ok('no errors on the page', !pageErrors.length);
  if (pageErrors.length) console.log(pageErrors);
  process.exit(failures ? 1 : 0);
}
export const wait = ms => new Promise(r => setTimeout(r, ms));
export async function until(check, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await check()) return true;
  return false;
}

// ---------- the app ----------
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const listen = server => new Promise(r => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// Serves the app folder the way GitHub Pages does.
export async function serveApp() {
  const server = http.createServer((req, res) => {
    const file = join(APP, new URL(req.url, 'http://x').pathname.replace(/\/$/, '/index.html'));
    if (!existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain' }).end(readFileSync(file));
  });
  const origin = `http://127.0.0.1:${await listen(server)}`;
  return { origin, url: origin + '/', stop: () => new Promise(r => { server.close(r); server.closeAllConnections(); }) };
}

let browser;
// Opens a new phone with its own storage. Signing up for push needs a live push service, so pass
// `subscription` to stand in for that one step.
export async function openPhone({ subscription, ...options } = {}) {
  browser ??= await chromium.launch({ channel: 'chromium', args: ['--no-proxy-server'] });
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, locale: 'en-US', timezoneId: 'Europe/Rome', ...options });
  if (subscription) await context.addInitScript(s => {
    const make = () => ({ ...s, toJSON: () => s, unsubscribe: async () => { localStorage.removeItem('test.sub'); return true; } });
    PushManager.prototype.subscribe = async o => { localStorage.setItem('test.sub', o.applicationServerKey.length); return make(); };
    PushManager.prototype.getSubscription = async () => localStorage.getItem('test.sub') ? make() : null;
    const real = window.fetch;
    window.calls = [];
    window.fetch = (url, o) => { calls.push([String(url), o?.body]); return real(url, o); };
  }, subscription);
  const page = await context.newPage();
  page.on('pageerror', e => pageErrors.push(e.message));
  return {
    page, context,
    tab: name => page.click(`#tabs [data-tab=${name}]`),
    text: selector => page.innerText(selector),
    saved: () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORE),
    hideToast: () => page.evaluate(() => { toast.hidden = true; }),
    shot: name => page.screenshot({ path: join(SHOTS, `${name}.png`) }),
    fits: () => page.evaluate(() => view.scrollWidth <= view.clientWidth && document.documentElement.scrollWidth <= innerWidth),
  };
}

// ---------- the alert server ----------
const phoneKeys = crypto.createECDH('prime256v1'), phoneAuth = crypto.randomBytes(16);
phoneKeys.generateKeys();
export const subscriptionFor = name => ({
  endpoint: `https://web.push.apple.com/${name}`,
  keys: { p256dh: phoneKeys.getPublicKey('base64url'), auth: phoneAuth.toString('base64url') },
});

export async function freePort() {
  const server = http.createServer(), port = await listen(server);
  await new Promise(r => server.close(r));
  return port;
}

let worker;
// Runs server/ with a stand-in for Apple's push service. `sent` collects each message, decrypted.
// Set `apple.status` and `apple.body` to choose how the stand-in answers.
export async function startServer({ origin = 'https://example.github.io', port, passcode = PASSCODE } = {}) {
  worker ??= (await build({ entryPoints: [join(APP, 'server/src/index.js')], bundle: true, format: 'esm', write: false, external: ['cloudflare:*'] })).outputFiles[0].text;
  const sent = [], apple = { status: 201, body: '' };
  const mf = new Miniflare({
    port, modules: [{ type: 'ESModule', path: 'index.js', contents: worker }], compatibilityDate: '2026-06-01',
    durableObjects: { ALERTS: { className: 'Alerts', useSQLite: true }, PEOPLE: { className: 'People', useSQLite: true } },
    bindings: { APP_ORIGIN: origin, APP_URL: 'https://example.github.io/hours/', ...(passcode && { PASSCODE: passcode }) },
    handleRuntimeStdio: (out, err) => { out.resume(); err.resume(); }, // refusals are logged on purpose
    outboundService: async req => {
      const headers = Object.fromEntries(req.headers), body = Buffer.from(await req.arrayBuffer());
      const [, token, key] = headers.authorization.match(/^vapid t=(.+), k=(.+)$/), [head, claims, signature] = token.split('.');
      const raw = Buffer.from(key, 'base64url'), jwk = { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') };
      // Be as strict as the real thing: a topic that isn't valid base64url once stopped every timer alert.
      const { topic } = headers, valid = /^[\w-]{1,32}$/.test(topic) && topic.length % 4 !== 1;
      sent.push({
        accepted: valid && apple.status < 300,
        at: Date.now(), to: req.url.split('/').pop(), headers, key, claims: JSON.parse(Buffer.from(claims, 'base64url')),
        signed: crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: crypto.createPublicKey({ format: 'jwk', key: jwk }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')),
        message: JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: phoneKeys, authSecret: phoneAuth.toString('base64url') })),
      });
      if (!valid) return new Response('{"reason":"BadWebPushTopic"}', { status: 400 });
      return new Response(apple.body, { status: apple.status });
    },
  });
  const url = (await mf.ready).origin;
  return {
    url, sent, apple, last: () => sent.at(-1), stop: () => mf.dispose(),
    // Leave body out for a GET. The token is the owner's passcode unless given.
    call: async (path, body, token = encodeURIComponent(PASSCODE)) => {
      const res = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
      return { status: res.status, data: await res.json() };
    },
  };
}
