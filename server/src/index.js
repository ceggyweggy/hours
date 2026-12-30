import { DurableObject } from 'cloudflare:workers';
import { b64, makeKeys, sendPush, unb64 } from './push.js';
import { AGAIN_AFTER, nextWeekly, skipPast, timerDue } from './when.js';

// Messages may only go to the browsers' own push services.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

// A newer alert replaces an undelivered one with the same topic. Topics have to be valid base64url, which a
// 5-letter word like 'timer' isn't, so keep every topic at 8 letters.
const TOPICS = { timer: 'longtime', review: 'weekview', test: 'testping' };

const isNumber = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
const isWhole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function check(body) {
  const { subscription: s, timer: t, review: r } = body || {};
  const url = URL.canParse(s?.endpoint) ? new URL(s.endpoint) : null;
  if (url?.protocol !== 'https:' || !PUSH_HOSTS.some(h => h.test(url.hostname))) return 'subscription';
  try { if (unb64(s.keys.p256dh).length !== 65 || unb64(s.keys.auth).length !== 16) return 'subscription'; } catch { return 'subscription'; }
  if (t !== null && !(t && typeof t.id === 'string' && typeof t.name === 'string' && isNumber(t.start, 0, 1e14) && isNumber(t.limitMinutes, 1, 10080))) return 'timer';
  if (r !== null) {
    if (!(r && isWhole(r.day, 0, 6) && isWhole(r.hour, 0, 23) && isWhole(r.minute, 0, 59) && typeof r.tz === 'string')) return 'review';
    try { new Intl.DateTimeFormat('en-US', { timeZone: r.tz }); } catch { return 'review'; }
  }
  return null;
}

const hours = ms => { const h = Math.round(ms / 360000) / 10; return `${h} ${h === 1 ? 'hour' : 'hours'}`; };

const hash = async s => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One person's alerts. The owner's is called 'me'. Everyone invited has their own, so nobody can see or replace another's.
export class Alerts extends DurableObject {
  // ---- invited people ----
  async admit(id, codeHash) {
    await this.off();
    await this.ctx.storage.put('person', { id, codeHash });
  }
  async dismiss() {
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  // Runs one of the methods below, only if the code is right. Nothing is stored for a code that's made up.
  async guest(codeHash, method, body) {
    const person = await this.ctx.storage.get('person');
    if (!person || person.codeHash !== codeHash) return { denied: true };
    return { value: await this[method](body) };
  }
  // Lets the owner's list show whether alerts are on, and nothing more.
  async report(on) {
    const person = await this.ctx.storage.get('person');
    if (person) await this.env.PEOPLE.getByName('people').setOn(person.id, on).catch(e => console.error('Status not updated', e.message));
  }

  async keys() {
    let keys = await this.ctx.storage.get('keys');
    if (!keys) { keys = await makeKeys(); await this.ctx.storage.put('keys', keys); }
    return keys;
  }
  async publicKey() { return (await this.keys()).publicKey; }

  // The app always sends the whole picture, so a missed message is put right by the next one.
  async sync({ subscription, timer, review }) {
    const store = this.ctx.storage, now = Date.now();
    const oldTimer = await store.get('timer') ?? null, oldReview = await store.get('review') ?? null, oldSub = await store.get('subscription');
    const sameTimer = timer && oldTimer && ['id', 'start', 'limitMinutes'].every(k => timer[k] === oldTimer[k]);
    const sameReview = review && oldReview && ['day', 'hour', 'minute', 'tz'].every(k => review[k] === oldReview[k]);
    const { endpoint, keys: { p256dh, auth } } = subscription;
    const next = {
      subscription: { endpoint, keys: { p256dh, auth } },
      timer: timer && (sameTimer ? { ...oldTimer, name: timer.name.slice(0, 30) }
        : skipPast({ id: timer.id, name: timer.name.slice(0, 30), start: timer.start, limitMinutes: timer.limitMinutes }, now)),
      review: review && (sameReview ? oldReview
        : { day: review.day, hour: review.hour, minute: review.minute, tz: review.tz, next: nextWeekly(now, review) }),
    };
    // Opening the app sends the same picture again. Writing only what changed keeps well inside the free plan.
    const changed = Object.entries({ subscription: oldSub, timer: oldTimer, review: oldReview }).filter(([k, old]) => !same(old, next[k])).map(([k]) => k);
    if (changed.length) await store.put(Object.fromEntries(changed.map(k => [k, next[k]])));
    if (changed.length || !await store.getAlarm()) await this.schedule();
    if (!oldSub) await this.report(true);
    return { ok: true, key: await this.publicKey(), problem: await store.get('problem') ?? null };
  }

  async schedule() {
    const store = this.ctx.storage;
    const due = [timerDue(await store.get('timer')), (await store.get('review'))?.next].filter(Boolean);
    if (due.length && await store.get('subscription')) await store.setAlarm(Math.min(...due));
    else if (await store.getAlarm()) await store.deleteAlarm();
  }

  async send(message, ttl) {
    const store = this.ctx.storage, sub = await store.get('subscription');
    if (!sub) return 0;
    const { status, reason } = await sendPush(sub, message, { keys: await this.keys(), contact: this.env.APP_URL, topic: TOPICS[message.type], ttl });
    // Remember a refusal so the app can show it, instead of alerts quietly going missing.
    if (status >= 400) await store.put('problem', `${status} ${/"reason"\s*:\s*"(\w+)"/.exec(reason)?.[1] || ''}`.trim());
    else if (await store.get('problem')) await store.delete('problem');
    if (status === 404 || status === 410) { await store.delete('subscription'); await this.report(false); } // the phone has turned alerts off
    // Throwing makes Cloudflare try the alarm again shortly.
    if (status === 429 || status >= 500) throw new Error(`Push service answered ${status}`);
    return status;
  }

  async alarm() {
    const store = this.ctx.storage, now = Date.now();
    const timer = await store.get('timer'), due = timerDue(timer);
    if (due && due <= now) {
      const ran = timer.limitMinutes * 60000 + (timer.sent ? AGAIN_AFTER : 0);
      await this.send({
        type: 'timer', id: timer.id, at: now,
        title: timer.sent ? `${timer.name} is still running after ${hours(ran)}` : `${timer.name} has been running for ${hours(ran)}`,
        body: 'Still going, or did you forget to stop it?',
      }, 4 * 3600);
      // Read again: the app may have stopped this timer while the message was going out.
      const latest = await store.get('timer');
      if (latest && latest.id === timer.id && latest.start === timer.start && latest.limitMinutes === timer.limitMinutes) await store.put('timer', { ...latest, sent: timer.sent + 1 });
    }
    const review = await store.get('review');
    if (review && review.next <= now) {
      await this.send({ type: 'review', at: now, title: 'Your week is ready to review', body: 'See where your hours went and note what to change.' }, 24 * 3600);
      const latest = await store.get('review');
      if (latest && latest.next === review.next) await store.put('review', { ...latest, next: nextWeekly(now, latest) });
    }
    await this.schedule();
  }

  async test() {
    try { return await this.send({ type: 'test', at: Date.now(), title: 'Alerts are working', body: 'This is a test from Hours.' }, 300); }
    catch { return 503; }
  }

  // Forgets everything except the server's own key.
  async off() {
    await this.ctx.storage.delete(['subscription', 'timer', 'review', 'problem']);
    await this.ctx.storage.deleteAlarm();
    await this.report(false);
  }
}

// The owner's list of invited people. It holds names and whether alerts are on, never the codes themselves.
export class People extends DurableObject {
  async list() { return await this.ctx.storage.get('people') || []; }
  async setOn(id, on) {
    const people = await this.list(), p = people.find(x => x.id === id);
    if (p && p.on !== on) { p.on = on; await this.ctx.storage.put('people', people); }
  }
  async add(name) {
    const people = await this.list();
    if (people.length >= 100) return null;
    const id = b64(crypto.getRandomValues(new Uint8Array(9)));
    await this.ctx.storage.put('people', [...people, { id, name, on: null }]);
    return this.newCode(id);
  }
  // Makes a code and forgets any earlier one. Only its hash is kept, so it can't be shown again.
  async newCode(id) {
    const people = await this.list(), p = people.find(x => x.id === id);
    if (!p) return null;
    const secret = b64(crypto.getRandomValues(new Uint8Array(24)));
    await this.env.ALERTS.getByName('p:' + id).admit(id, await hash(secret));
    await this.ctx.storage.put('people', (await this.list()).map(x => x.id === id ? { ...x, on: null } : x)); // null: not set up yet
    return { id, code: `${id}.${secret}` };
  }
  async remove(id) {
    if (!(await this.list()).some(p => p.id === id)) return;
    await this.env.ALERTS.getByName('p:' + id).dismiss();
    await this.ctx.storage.put('people', (await this.list()).filter(p => p.id !== id));
  }
}

async function samePasscode(given, wanted) {
  const [a, b] = await Promise.all([given, wanted].map(async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))));
  return a.reduce((diff, v, i) => diff | (v ^ b[i]), 0) === 0;
}

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.APP_ORIGIN, 'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '86400', Vary: 'Origin',
    };
    const reply = (status, data) => Response.json(data, { status, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!env.PASSCODE) return reply(503, { error: 'no-passcode' });
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    const [, id, secret] = token.match(/^([\w-]{12})\.([\w-]{32})$/) || [];
    const owner = await samePasscode(token, encodeURIComponent(env.PASSCODE));
    if (!owner && !id) return reply(401, { error: 'passcode' });

    // Everyone, the owner included, only ever reaches their own alerts.
    const run = async (method, body) => {
      if (owner) return { value: await env.ALERTS.getByName('me')[method](body) };
      return env.ALERTS.getByName('p:' + id).guest(await hash(secret), method, body);
    };
    const answer = async (method, body, shape) => {
      const { denied, value } = await run(method, body);
      return denied ? reply(401, { error: 'invite' }) : reply(200, shape(value));
    };
    const text = req.method === 'POST' ? await req.text() : '';
    let body = null;
    try { if (text.length < 5000) body = JSON.parse(text); } catch { /* checked below */ }

    const route = `${req.method} ${new URL(req.url).pathname}`;
    switch (route) {
      case 'GET /key': return answer('publicKey', null, key => ({ key, owner }));
      case 'POST /sync': {
        const bad = check(body);
        return bad ? reply(400, { error: bad }) : answer('sync', body, v => ({ ...v, owner }));
      }
      case 'POST /test': return answer('test', null, status => ({ status }));
      case 'POST /off': return answer('off', null, () => ({ ok: true }));
    }
    if (!owner) return reply(404, { error: 'not-found' });

    const people = env.PEOPLE.getByName('people');
    switch (route) {
      case 'GET /people': return reply(200, { people: await people.list() });
      case 'POST /people': {
        const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 30) : '';
        if (!name) return reply(400, { error: 'name' });
        const made = await people.add(name);
        return made ? reply(200, made) : reply(409, { error: 'full' });
      }
      case 'POST /people/renew': {
        const made = await people.newCode(String(body?.id));
        return made ? reply(200, made) : reply(404, { error: 'not-found' });
      }
      case 'POST /people/remove': await people.remove(String(body?.id)); return reply(200, { ok: true });
      default: return reply(404, { error: 'not-found' });
    }
  },
};
