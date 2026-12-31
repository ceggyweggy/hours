// The timer, editing entries, backups and working offline.
import { join } from 'node:path';
import { SMALL_PHONE, finish, ok, openPhone, serveApp } from './setup.mjs';

const app = await serveApp(), { page, context, tab, text, saved, hideToast, shot, fits } = await openPhone();
await page.clock.install({ time: new Date('2026-12-30T09:55:00Z') });
await page.goto(app.url);

// ---- timer ----
await page.click('[aria-label="Start Classes"]');
await page.clock.runFor(65 * 60000);
const lag = await page.evaluate(() => {
  const [h, m, s] = document.querySelector('#clock').textContent.split(':').map(Number);
  return (Date.now() - L.running(state).start) / 1000 - (h * 3600 + m * 60 + s);
});
ok('clock matches the time since the start', lag >= 0 && lag < 2);
await page.click('[aria-label="Start Work"]');
let entries = (await saved()).entries;
ok('starting another ends the first', entries.length === 2 && entries[0].end && entries[1].end === null);
await page.reload();
ok('timer survives closing the app', await page.locator('[aria-label="Stop Work"]').count() === 1);
await page.clock.runFor(20000);
await page.click('[aria-label="Stop Work"]');
ok('under a minute is not saved', (await saved()).entries.length === 1);
await page.click('#toast button');
ok('undo brings it back', (await saved()).entries.length === 2);
await page.clock.runFor(30 * 60000);

// ---- a week of entries ----
await page.evaluate(() => {
  const at = (d, h) => new Date(2026, 11, d, 0, h * 60).getTime(), add = (c, d, a, b) => state.entries.push(L.newEntry(c, at(d, a), at(d, b)));
  add('sleeping', 27, 23.5, 31.5); add('classes', 28, 9, 12); add('work', 28, 13, 17.5); add('relaxing', 28, 19, 23); add('sleeping', 28, 24, 32);
  add('work', 29, 9, 14); add('classes', 29, 15, 17); add('relaxing', 29, 18, 22.5); add('sleeping', 29, 23, 31.25);
  state.categories[0].goalHours = 15;
  save(); draw();
});
ok('sleep past midnight is split between days', (await text('[aria-label="Start Sleeping"]')).includes('7h 15m'));
await hideToast(); await shot('now');

// ---- editing ----
await tab('day'); await shot('day');
await page.click('.log .gap button >> nth=0');
await page.selectOption('[name=cat]', 'work');
await page.fill('[name=start]', '2026-12-30T06:30');
await page.fill('[name=note]', '<b>x</b>');
await page.click('dialog .main');
ok('overlap is explained before saving', await text('dialog .main') === 'Save and trim');
await page.click('dialog .main');
entries = (await saved()).entries.sort((a, b) => a.start - b.start);
const sleep = entries.filter(e => e.categoryId === 'sleeping').at(-1);
ok('overlapped entry is trimmed', sleep.end - sleep.start === 7.5 * 3600000);
ok('no entries overlap', entries.every((e, i) => !i || entries[i - 1].end <= e.start));
ok('notes can’t add HTML', await page.locator('.log b').count() === 0);
await page.click('text=Add entry');
await page.fill('[name=end]', '2027-01-05T10:00');
await page.click('dialog .main');
ok('future times are refused', (await text('dialog .msg')).includes('future'));
await page.click('text=Cancel');
await tab('now');
await page.click('text=Change start');
await page.fill('[name=start]', '2026-12-30T11:30');
await page.click('dialog .main'); await page.click('dialog .main');
ok('a running start can be changed', (await saved()).entries.find(e => e.end === null).start === Date.parse('2026-12-30T10:30:00Z'));

// ---- week and setup ----
await tab('week');
ok('week shows the goal', (await text('.totals')).includes('of 15h'));
await hideToast(); await shot('week');
await page.click('[aria-label="Open Tuesday"]');
ok('a day opens from the week', await text('h1') === 'Yesterday');
await tab('setup');
await page.click('text=Add category');
await page.fill('[name=name]', 'Exercise');
await page.fill('[name=goal]', '3,5');
await page.click('dialog .main');
ok('category added, with a decimal comma', (await saved()).categories.at(-1).goalHours === 3.5);

// ---- backup ----
await page.evaluate(() => { navigator.canShare = undefined; }); // download instead of the share sheet
const [download] = await Promise.all([page.waitForEvent('download'), page.click('text=Save backup')]);
const file = await download.path(), before = JSON.stringify(await saved());
await page.evaluate(() => { state = L.fresh(); save(); draw(); });
await page.setInputFiles('#restore-file', { name: 'backup.json', mimeType: 'application/json', buffer: (await import('node:fs')).readFileSync(file) });
await page.click('dialog .main');
ok('backup restores everything', JSON.stringify(await saved()) === before);
await page.setInputFiles('#restore-file', join(import.meta.dirname, 'README.md'));
await page.waitForFunction(() => toast.textContent.includes('isn’t'));
ok('other files are refused, data kept', JSON.stringify(await saved()) === before);
await page.setViewportSize(SMALL_PHONE);
for (const t of ['now', 'day', 'week', 'setup']) { await tab(t); ok(`${t} fits a small phone`, await fits()); }

// ---- offline ----
const second = await context.newPage();
await second.goto(app.url);
await second.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
await second.reload();
await second.waitForTimeout(500);
await app.stop();
await second.reload();
ok('opens offline', await second.locator('.field').count() >= 4);
finish();
