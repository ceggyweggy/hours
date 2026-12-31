// The app and server together: connecting, long timers, notifications and the weekly review.
import { HOUR, PASSCODE, SMALL_PHONE, finish, freePort, ok, openPhone, serveApp, startServer, subscriptionFor, until, wait } from './setup.mjs';

const app = await serveApp(), port = await freePort();
let server = await startServer({ origin: app.origin, port });
const { page, context, tab, text, hideToast, shot, fits } = await openPhone({ subscription: subscriptionFor('me'), permissions: ['notifications'] });
await page.goto(app.url);
const lastSync = () => page.evaluate(() => JSON.parse(calls.filter(c => c[0].endsWith('/sync')).at(-1)?.[1] || 'null'));

// ---- connecting ----
ok('nothing is sent before connecting', await page.evaluate(() => { save(); return calls.length === 0; }));
await tab('setup');
await page.click('[data-act=alerts-connect]');
await page.click('text=I run my own server');
await page.fill('[name=url]', server.url); await page.fill('[name=pass]', 'wrong'); await page.click('dialog .main');
ok('wrong passcode is explained', await until(async () => (await text('dialog .msg')).includes('doesn’t match')));
await page.fill('[name=pass]', PASSCODE); await page.click('dialog .main');
await page.click('[data-act=alerts-on]');
ok('alerts turn on', await until(async () => (await text('#toast')).includes('Alerts are on')));
await hideToast(); await shot('alerts-setup');
await page.click('text=Send test alert');
ok('test alert is sent', await until(() => server.last()?.message.type === 'test'));

// ---- a long timer ----
await tab('now');
await page.click('[aria-label="Start Work"]');
await until(async () => (await lastSync())?.timer);
const sent = await lastSync();
ok('only the promised details leave the phone', Object.keys(sent).join() === 'subscription,timer,review' && Object.keys(sent.timer).join() === 'id,name,start,limitMinutes' && Object.keys(sent.review).join() === 'day,hour,minute,tz');
await page.evaluate(h => { L.running(state).start = Date.now() - 4 * h + 2000; save(); draw(); }, HOUR);
ok('alert sent at the limit', await until(() => server.last().accepted && server.last().message.title === 'Work has been running for 4 hours', 6000));

// Hand the message to the service worker, as Apple would.
const devtools = await context.newCDPSession(page);
let registrationId;
devtools.on('ServiceWorker.workerRegistrationUpdated', e => { registrationId = e.registrations.at(-1)?.registrationId ?? registrationId; });
await devtools.send('ServiceWorker.enable');
await until(() => registrationId);
const push = JSON.stringify(server.last().message);
ok('notification appears', await until(async () => {
  // A browser that has only just started can drop this simulated push, so send it again if nothing shows. Repeats replace each other.
  await devtools.send('ServiceWorker.deliverPushMessage', { origin: app.url, registrationId, data: push });
  await wait(500);
  return page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).some(n => n.title === 'Work has been running for 4 hours'));
}, 8000));
await tab('week');
await context.serviceWorkers()[0].evaluate(async () => {
  const [notification] = await self.registration.getNotifications();
  self.dispatchEvent(new NotificationEvent('notificationclick', { notification }));
});
ok('tapping it asks if you’re still going', await until(() => page.evaluate(() => sheet.open && sheet.textContent.includes('Is Work still going?'))));
await shot('still-going');
await page.click('dialog .main');
await page.reload(); await wait(300);
ok('the answer is remembered', !await page.evaluate(() => sheet.open) && await text('.current .name') === 'Work');
await page.evaluate(h => { // move everything 2 hours back
  const checked = JSON.parse(localStorage.getItem('hours.checked'));
  checked.at -= 2 * h; localStorage.setItem('hours.checked', JSON.stringify(checked));
  L.running(state).start -= 2 * h; save();
}, HOUR);
await page.reload();
ok('asks once more 2 hours later, even without an alert', await until(() => page.evaluate(() => sheet.open)));
await page.click('text=It ended earlier');
const start = await page.evaluate(() => L.running(state).start), setEnd = async t => { await page.fill('[name=end]', await page.evaluate(x => local(x), t)); await page.click('dialog .main'); };
await setEnd(start - HOUR);
ok('an end before the start is refused', (await text('dialog .msg')).includes('has to be after'));
await setEnd(start + HOUR);
ok('earlier end saved', await page.evaluate(() => { const e = state.entries.at(-1); return !L.running(state) && Math.abs(e.end - e.start - L.HOUR) < L.MIN; }));
ok('the server is told it stopped', await until(async () => (await lastSync()).timer === null));

// ---- server trouble ----
await server.stop();
await hideToast(); await tab('now');
await page.click('[aria-label="Start Classes"]');
ok('tracking works while the server is down', await text('.current .name') === 'Classes');
await tab('setup');
ok('Setup says so', await until(async () => (await text('#view')).includes('Couldn’t reach the alert server')));
server = await startServer({ origin: app.origin, port }); // a new one, with a new key
await page.evaluate(() => dispatchEvent(new Event('online')));
ok('a reset server is noticed', await until(async () => (await text('#view')).includes('The alert server was reset')));
await page.click('[data-act=alerts-on]');
await until(() => page.evaluate(() => alerts.on && !alertsProblem));
await page.selectOption('[data-review=day]', '1'); await page.fill('[data-review=time]', '08:30');
ok('a new review time is sent', await until(async () => { const { review: r } = await lastSync(); return r.day === 1 && r.hour === 8 && r.minute === 30; }));
await page.click('text=Turn off alerts');
ok('alerts turn off', await until(async () => (await text('#toast')).includes('Alerts are off')));

// ---- weekly review, on a Wednesday at noon ----
await page.clock.install({ time: new Date('2026-12-30T11:00:00Z') });
await page.evaluate(() => {
  const at = (d, h) => new Date(2026, 11, d, h).getTime();
  const add = (c, d, a, b, ...labels) => { const e = L.newEntry(c, at(d, a), at(d, b)); e.labels = labels.map(l => L.addLabel(state, l)); state.entries.push(e); };
  state.entries = [];
  add('classes', 28, 9, 12, 'CS 170', 'Lecture'); add('classes', 29, 9, 12); add('work', 28, 13, 18, '<i>x'); add('relaxing', 29, 19, 23); add('sleeping', 29, 0, 8); add('sleeping', 30, 0, 8);
  add('classes', 21, 9, 13, 'CS 170', 'Reading'); add('work', 22, 13, 20); add('sleeping', 22, 0, 9); add('sleeping', 23, 0, 7);
  add('work', 24, 9, 20); // later in the week than now, so it mustn't count
  state.categories[0].goalHours = 15; state.reviews['2026-12-21'] = 'Start work earlier <b>';
  save();
});
await page.goto(`${app.url}?alert=review&at=${Date.parse('2026-12-30T10:59:00Z')}`);
ok('the review alert opens the review', await text('h1') === 'Weekly review' && !page.url().includes('?'));
const review = (await text('.review')).replace(/\s+/g, ' ');
ok('compared with the same point last week', review.includes('Classes 6h 00m of 15h 2h 00m more') && review.includes('Work 5h 00m 2h 00m less') && review.includes('Not logged 29h 00m'));
ok('labels show their change, even at zero', review.includes('CS 170 1h 00m less 3h 00m Lecture 3h 00m more 3h 00m Reading 4h 00m less 0m No label 3h 00m more 3h 00m'));
ok('typed text can’t add HTML', review.includes('<i>x 5h 00m') && await text('.last-note') === 'Start work earlier <b>');
await shot('review');
await page.fill('textarea', 'Fewer late nights');
await page.reload();
ok('the note is kept', await page.evaluate(() => state.reviews['2026-12-28']) === 'Fewer late nights');
ok('backups hold notes but not the passcode', await page.evaluate(() => { const t = JSON.stringify(state); return JSON.stringify(L.parse(t)) === t && !t.includes('passcode'); }));
await tab('week');
await page.click('text=Review this week');
ok('opens from Week too', await text('h1') === 'Weekly review');
await page.setViewportSize(SMALL_PHONE);
ok('fits a small phone', await fits());
finish();
