import { DurableObject } from 'cloudflare:workers';
import { makeKeys, sendPush, unb64 } from './push.js';
import { AGAIN_AFTER, nextWeekly, skipPast, timerDue } from './when.js';

// Messages may only go to the browsers' own push services.
const PUSH_HOSTS = [/(^|\.)push\.apple\.com$/, /^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];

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

export class Alerts extends DurableObject {
  async keys() {
    let keys = await this.ctx.storage.get('keys');
    if (!keys) { keys = await makeKeys(); await this.ctx.storage.put('keys', keys); }
    return keys;
  }
  async publicKey() { return (await this.keys()).publicKey; }

  // The app always sends the whole picture, so a missed message is put right by the next one.
  async sync({ subscription, timer, review }) {
    const store = this.ctx.storage, now = Date.now();
    const oldTimer = await store.get('timer'), oldReview = await store.get('review');
    const sameTimer = timer && oldTimer && ['id', 'start', 'limitMinutes'].every(k => timer[k] === oldTimer[k]);
    const sameReview = review && oldReview && ['day', 'hour', 'minute', 'tz'].every(k => review[k] === oldReview[k]);
    const { endpoint, keys: { p256dh, auth } } = subscription;
    await store.put({
      subscription: { endpoint, keys: { p256dh, auth } },
      timer: timer && (sameTimer ? { ...oldTimer, name: timer.name.slice(0, 30) }
        : skipPast({ id: timer.id, name: timer.name.slice(0, 30), start: timer.start, limitMinutes: timer.limitMinutes }, now)),
      review: review && (sameReview ? oldReview
        : { day: review.day, hour: review.hour, minute: review.minute, tz: review.tz, next: nextWeekly(now, review) }),
    });
    await this.schedule();
    return { ok: true, key: await this.publicKey() };
  }

  async schedule() {
    const store = this.ctx.storage;
    const due = [timerDue(await store.get('timer')), (await store.get('review'))?.next].filter(Boolean);
    if (due.length && await store.get('subscription')) await store.setAlarm(Math.min(...due));
    else await store.deleteAlarm();
  }

  async send(message, topic, ttl) {
    const store = this.ctx.storage, sub = await store.get('subscription');
    if (!sub) return 0;
    const status = await sendPush(sub, message, { keys: await this.keys(), contact: this.env.APP_URL, topic, ttl });
    if (status === 404 || status === 410) await store.delete('subscription'); // the phone has turned alerts off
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
      }, 'timer', 4 * 3600);
      // Read again: the app may have stopped this timer while the message was going out.
      const latest = await store.get('timer');
      if (latest && latest.id === timer.id && latest.start === timer.start && latest.limitMinutes === timer.limitMinutes) await store.put('timer', { ...latest, sent: timer.sent + 1 });
    }
    const review = await store.get('review');
    if (review && review.next <= now) {
      await this.send({ type: 'review', at: now, title: 'Your week is ready to review', body: 'See where your hours went and note what to change.' }, 'review', 24 * 3600);
      const latest = await store.get('review');
      if (latest && latest.next === review.next) await store.put('review', { ...latest, next: nextWeekly(now, latest) });
    }
    await this.schedule();
  }

  async test() {
    try { return await this.send({ type: 'test', at: Date.now(), title: 'Alerts are working', body: 'This is a test from Hours.' }, 'test', 300); }
    catch { return 503; }
  }

  // Forgets everything except the server's own key.
  async off() {
    await this.ctx.storage.delete(['subscription', 'timer', 'review']);
    await this.ctx.storage.deleteAlarm();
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
    if (!await samePasscode((req.headers.get('Authorization') || '').replace(/^Bearer /, ''), encodeURIComponent(env.PASSCODE))) return reply(401, { error: 'passcode' });

    const me = env.ALERTS.getByName('me');
    switch (`${req.method} ${new URL(req.url).pathname}`) {
      case 'GET /key': return reply(200, { key: await me.publicKey() });
      case 'POST /sync': {
        const text = await req.text();
        let body;
        try { body = text.length < 5000 ? JSON.parse(text) : null; } catch { body = null; }
        const bad = check(body);
        return bad ? reply(400, { error: bad }) : reply(200, await me.sync(body));
      }
      case 'POST /test': return reply(200, { status: await me.test() });
      case 'POST /off': await me.off(); return reply(200, { ok: true });
      default: return reply(404, { error: 'not-found' });
    }
  },
};
