// The alert server alone, with real alarms. Timers are given starts that make them due within seconds.
import { HOUR, finish, ok, startServer, subscriptionFor, until, wait } from './setup.mjs';
import { nextWeekly, skipPast } from '../server/src/when.js';

const server = await startServer(), { call, sent, last, apple } = server, phone = subscriptionFor('me');
const timer = (id, hours = 4) => ({ id, name: 'Work', start: Date.now() - hours * HOUR + 1500, limitMinutes: 240 });
const sync = (t, review = null, subscription = phone) => call('/sync', { subscription, timer: t, review });

// ---- who and what gets in ----
ok('wrong passcode refused', (await call('/key', undefined, 'nope')).status === 401);
const { key } = (await call('/key')).data;
ok('its key stays the same', key.length === 87 && (await call('/key')).data.key === key);
for (const endpoint of ['https://evil.example/x', 'https://push.apple.com.evil.example/x', 'http://web.push.apple.com/x'])
  ok(`won’t send to ${endpoint}`, (await sync(null, null, { ...phone, endpoint })).status === 400);
ok('bad time zone refused', (await sync(null, { day: 0, hour: 19, minute: 0, tz: 'Moon/Base' })).status === 400);

// ---- timers ----
const first = timer('e1');
await sync(first); await sync(first); await wait(2600);
ok('one alert at the limit, accepted by Apple', sent.length === 1 && last().accepted && last().message.title === 'Work has been running for 4 hours' && last().at >= first.start + 4 * HOUR);
ok('signed for Apple with its own key', last().signed && last().key === key && last().claims.aud === 'https://web.push.apple.com' && last().claims.exp - Date.now() / 1000 < 86400);
await sync(first); await wait(600);
ok('opening the app again doesn’t repeat it', sent.length === 1);
await sync(timer('e2', 6)); await wait(2600);
ok('second alert 2 hours later', sent.length === 2 && last().message.title === 'Work is still running after 6 hours');
await wait(1000);
ok('and then no more', sent.length === 2);
await sync(timer('e3')); await sync(null); await wait(2500);
ok('stopping cancels it', sent.length === 2);
await sync(timer('e4')); await sync({ ...timer('e5'), start: Date.now() }); await wait(2500);
ok('switching replaces it', sent.length === 2);
await sync(timer('e6', 5)); await wait(800);
ok('already past the limit is left to the app', sent.length === 2);

// ---- when Apple says no ----
apple.status = 500;
await sync(timer('e7')); await until(() => last().message.id === 'e7');
const tries = sent.length;
apple.status = 201;
ok('tries again after an error', await until(() => sent.length > tries && last().message.id === 'e7', 8000));
await wait(300);
Object.assign(apple, { status: 400, body: '{"reason":"BadThing"}' });
await call('/test', {});
Object.assign(apple, { status: 201, body: '' });
ok('a refusal is reported to the app', (await sync(null)).data.problem === '400 BadThing');
await call('/test', {});
ok('and cleared once one gets through', (await sync(null)).data.problem === null);
apple.status = 410;
await call('/test', {});
apple.status = 201;
ok('a phone that turned alerts off is forgotten', (await call('/test', {})).data.status === 0);
await sync(timer('e8')); await call('/off', {});
let count = sent.length;
await wait(2300);
ok('off means off', sent.length === count);

// ---- weekly review, at the next whole minute ----
const due = new Date(Math.ceil((Date.now() + 1000) / 60000) * 60000);
await sync(null, { day: due.getUTCDay(), hour: due.getUTCHours(), minute: due.getUTCMinutes(), tz: 'UTC' });
await wait(due - Date.now() + 1500);
ok('weekly review alert, accepted by Apple', sent.length === count + 1 && last().accepted && last().message.type === 'review' && last().at >= +due);
await server.stop();

const closed = await startServer({ passcode: null });
ok('closed until a passcode is set', (await closed.call('/key')).status === 503);
await closed.stop();

const next = (from, tz) => new Date(nextWeekly(Date.parse(from), { day: 0, hour: 19, minute: 0, tz })).toISOString().slice(0, 16);
ok('Sunday 7pm in Rome', next('2026-12-30T11:00Z', 'Europe/Rome') === '2027-01-03T18:00');
ok('Sunday 7pm in California', next('2026-12-30T11:00Z', 'America/Los_Angeles') === '2027-01-04T03:00');
ok('just sent means next week', next('2027-01-03T18:00Z', 'Europe/Rome') === '2027-01-10T18:00');
ok('the day the clocks go forward', next('2027-03-27T12:00Z', 'Europe/Rome') === '2027-03-28T17:00');
ok('overdue alerts are skipped', skipPast({ start: 0, limitMinutes: 60 }, 2 * HOUR).sent === 1 && skipPast({ start: 0, limitMinutes: 60 }, 3 * HOUR).sent === 2);
finish();
