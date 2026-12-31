// Labels: adding, merging, deleting, and choosing which categories each is for.
import { SMALL_PHONE, STORE, finish, ok, openPhone, serveApp } from './setup.mjs';

const app = await serveApp();

// ---- starting from data saved before labels existed ----
{
  const { page, tab, text, saved, hideToast, shot } = await openPhone();
  await page.clock.install({ time: new Date('2026-12-30T13:00:00Z') });
  await page.goto(app.url);
  await page.evaluate(key => {
    const at = (d, h) => new Date(2026, 11, d, h).getTime();
    localStorage.setItem(key, JSON.stringify({
      version: 1,
      categories: [['classes', 'Classes', '#F5B82E'], ['work', 'Work', '#EE7A8B'], ['relaxing', 'Relaxing', '#5CC2A5'], ['sleeping', 'Sleeping', '#4B59BE']]
        .map(([id, name, color]) => ({ id, name, color, parentId: null, goalHours: null, hidden: false })),
      entries: [
        { id: 'a', categoryId: 'classes', start: at(29, 9), end: at(29, 12), note: '', tz: 'Europe/Rome' },
        { id: 'r', categoryId: 'work', start: at(30, 13), end: null, note: '', tz: 'Europe/Rome' },
      ],
    }));
  }, STORE);
  await page.reload();
  ok('first-version data loads, timer still running', await page.locator('[aria-label="Stop Work"]').count() === 1 && await page.evaluate(() => state.entries.length) === 2);
  const entry = async id => (await saved()).entries.find(e => e.id === id);

  await page.click('.quick .add');
  await page.fill('[name=newLabel]', 'Research'); await page.click('[data-act=pick-new]');
  await page.fill('[name=newLabel]', '  Tutoring '); await page.click('dialog .main');
  ok('labels saved, including one not yet added', (await entry('r')).labels.join() === 'Research,Tutoring');
  ok('a label made while logging belongs to that category', (await saved()).labels.every(l => l.categories.join() === 'work'));
  await page.click('.quick .tag >> text=Tutoring');
  ok('turning a label off keeps the timer running', (await entry('r')).labels.join() === 'Research' && (await entry('r')).end === null);

  await tab('day');
  await page.click('[aria-label="Previous day"]');
  await page.click('.log [data-act=edit]');
  await page.fill('[name=newLabel]', 'CS 170'); await page.keyboard.press('Enter');
  ok('Enter adds a label without closing the sheet', await page.locator('dialog[open]').count() === 1);
  await page.fill('[name=newLabel]', 'cs 170'); await page.click('[data-act=pick-new]');
  await page.fill('[name=newLabel]', 'Lecture'); await page.click('dialog .main');
  ok('no duplicates that differ only in capitals', (await entry('a')).labels.join() === 'CS 170,Lecture');

  await page.evaluate(() => {
    const at = (d, h) => new Date(2026, 11, d, h).getTime();
    const add = (c, d, a, b, labels) => { const e = L.newEntry(c, at(d, a), at(d, b)); e.labels = labels.map(l => L.addLabel(state, l)); L.put(state, e, Date.now()); };
    add('classes', 28, 9, 12, ['CS 170', 'Homework']); add('work', 28, 13, 17, ['Research', 'Meeting']); add('classes', 30, 11, 12, []);
    save(); draw();
  });
  await tab('week');
  const totals = await text('.totals');
  ok('week is broken down by label', totals.includes('CS 170') && totals.includes('No label'));
  await hideToast(); await shot('labels-week');

  const open = async name => { await page.click(`.label[data-label=${name}] summary`); await page.click(`.label[data-label=${name}] >> text=Rename or delete`); };
  await tab('setup');
  await open('Homework');
  await page.fill('[name=name]', 'lecture'); await page.click('dialog .main');
  ok('merging is confirmed first', await text('dialog .main') === 'Merge labels');
  await page.click('dialog .main');
  let all = JSON.stringify(await saved());
  ok('merged', !all.includes('Homework') && (await saved()).labels.filter(l => l.name === 'Lecture').length === 1);
  await open('Research');
  await page.click('text=Delete label');
  ok('deleted', !JSON.stringify(await saved()).includes('Research'));
  await page.click('#toast button');
  ok('undo delete', JSON.stringify(await saved()) === all);
  ok('labels survive a backup', await page.evaluate(() => { const t = JSON.stringify(state); return JSON.stringify(L.parse(t)) === t; }));
  ok('spreadsheet has labels, and can’t run formulas', await page.evaluate(() => {
    const s = L.fresh(), e = L.newEntry('work', 0, L.HOUR, '=1+1');
    e.labels = ['A', 'B']; s.entries.push(e);
    return L.csv(s).includes('"A; B"') && L.csv(s).includes(`"'=1+1"`);
  }));
}

// ---- choosing categories, starting from labels saved as plain names ----
{
  const { page, tab, text, saved, fits, shot } = await openPhone();
  await page.goto(app.url);
  await page.evaluate(key => {
    const s = JSON.parse(JSON.stringify(state)), now = Date.now(), e = L.newEntry('classes', now - 7200000, now - 3600000);
    e.labels = ['CS 170']; s.entries = [e]; s.labels = ['CS 170', 'Research', 'Friends'];
    localStorage.setItem(key, JSON.stringify(s));
  }, STORE);
  await page.reload();
  const row = name => `.label[data-label="${name}"]`, open = name => page.click(`${row(name)} summary`);
  const toggle = (name, category) => page.click(`${row(name)} .options >> text="${category}"`);
  const chosen = async name => (await saved()).labels.find(l => l.name === name)?.categories.join();

  await tab('setup');
  ok('older labels are for all categories', await page.locator('.label .where >> text=All categories').count() === 3);
  await open('CS 170'); await toggle('CS 170', 'Classes');
  ok('one category', await chosen('CS 170') === 'classes' && await text(`${row('CS 170')} .where`) === 'Classes');
  await open('Research'); await toggle('Research', 'Classes'); await toggle('Research', 'Work');
  ok('several categories', await chosen('Research') === 'classes,work');
  await toggle('CS 170', 'Classes');
  ok('none left means all', await chosen('CS 170') === '');
  await toggle('CS 170', 'Classes');
  await open('Friends'); await toggle('Friends', 'Relaxing');
  await shot('labels-setup');
  await page.click('[data-act=new-label]');
  await page.fill('[name=name]', 'Meeting'); await page.click('dialog .main');
  ok('a new label opens, ready to choose', await page.isVisible(`${row('Meeting')} .options`));
  await toggle('Meeting', 'Work');

  await tab('now');
  await page.click('[aria-label="Start Work"]');
  ok('Now offers only this category’s labels', (await page.locator('.quick .tag').allInnerTexts()).join() === 'Add label,Research,Meeting');
  await tab('day');
  await page.click('text=Add entry');
  const mine = async () => (await page.locator('.mine .tick').allInnerTexts()).sort().join();
  ok('entry form offers this category’s labels', await mine() === 'CS 170,Research');
  await page.click('.mine >> text=CS 170');
  await page.selectOption('[name=cat]', 'work');
  ok('changing category re-sorts, and ticked labels stay', await mine() === 'CS 170,Meeting,Research');
  await page.click('.others summary');
  ok('other labels can still be used', await page.isVisible('.others >> text=Friends'));
  await page.click('text=Cancel');

  await tab('setup');
  await page.click(`${row('Meeting')} >> text=Rename or delete`);
  await page.fill('[name=name]', 'friends'); await page.click('dialog .main'); await page.click('dialog .main');
  ok('merging joins their categories', await chosen('Friends') === 'relaxing,work' && await chosen('Meeting') === undefined);
  await page.setViewportSize(SMALL_PHONE);
  ok('fits a small phone', await fits());
}
finish();
