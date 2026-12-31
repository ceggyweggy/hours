// Colours, archiving, reordering, and the Now screen keeping still.
import { PHONE, SMALL_PHONE, STORE, finish, ok, openPhone, serveApp } from './setup.mjs';

const app = await serveApp();

// ---- colours ----
{
  const { page, tab, text, saved, shot } = await openPhone();
  await page.goto(app.url);
  const edit = async name => { await tab('setup'); await page.click(`.cats >> text=${name}`); };
  const box = c => `[aria-label="${c} value, 0 to 255"]`, slider = c => `[aria-label="${c} slider"]`;
  await edit('Classes');
  ok('sliders start at the current colour', (await Promise.all(['Red', 'Green', 'Blue'].map(c => page.inputValue(box(c))))).join() === '245,184,46');
  await page.fill(box('Red'), '30');
  ok('typing moves the slider', await page.inputValue(slider('Red')) === '30');
  await page.fill(slider('Blue'), '200');
  ok('sliding fills the box', await page.inputValue(box('Blue')) === '200');
  await shot('colour');
  await page.click('dialog .main');
  ok('colour saved', (await saved()).categories[0].color === '#1EB8C8');
  await edit('Work');
  await page.fill(box('Green'), '300');
  await page.click('dialog .main');
  ok('300 is refused', (await text('dialog .msg')).includes('0 to 255'));
  await page.setViewportSize(SMALL_PHONE);
  ok('colour sheet fits a small phone', await page.evaluate(() => sheet.scrollWidth <= sheet.clientWidth));
  ok('text is readable on every colour', await page.evaluate(() => {
    for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) {
      const c = L.toHex([r, g, b]);
      if (L.contrast(c, L.textOn(c)) < 4.5) return false;
    }
    return true;
  }));
}

// ---- archive ----
{
  const { page, tab, text, saved, shot } = await openPhone();
  await page.goto(app.url);
  const archived = async name => (await saved()).categories.find(c => c.name === name).archived;
  const archive = async name => { await page.click(`#order >> text=${name}`); await page.click('text=Archive category'); };
  // The first versions stored "hidden" instead.
  await page.evaluate(key => {
    const s = JSON.parse(JSON.stringify(state)), now = Date.now();
    s.categories.forEach(c => { delete c.archived; c.hidden = c.id === 'relaxing'; });
    s.entries.push(L.newEntry('classes', now - 600000, now - 1000));
    localStorage.setItem(key, JSON.stringify(s));
  }, STORE);
  await page.reload();
  await tab('setup');
  ok('a category hidden in an old version is archived', /^Archived\s*1$/.test(await text('#archived summary')) && !await page.isVisible('[aria-label="Restore Relaxing"]'));
  await archive('Classes');
  ok('archived', await archived('Classes'));
  await page.click('#archived summary');
  ok('the arrow opens the list', await page.isVisible('[aria-label="Restore Classes"]'));
  await shot('archive');
  await tab('now');
  ok('gone from Now', await page.locator('.field').count() === 2);
  await tab('week');
  ok('still counted in Week', (await text('.totals')).includes('Classes'));
  await tab('day');
  ok('entry kept in Day', (await text('.log')).includes('Classes'));
  await page.click('text=Add entry');
  ok('not offered for new entries', !(await text('[name=cat]')).includes('Classes'));
  await page.click('text=Cancel');
  await tab('setup');
  await page.click('[aria-label="Restore Relaxing"]');
  ok('restored, and the list stays open', !await archived('Relaxing') && await page.isVisible('[aria-label="Restore Classes"]'));
  await page.click('#toast button');
  ok('undo', await archived('Relaxing'));
  await archive('Work');
  await archive('Sleeping');
  ok('the last category can’t be archived', !await archived('Sleeping') && (await text('dialog .msg')).includes('at least one'));
}

// ---- reordering ----
{
  const { page, context, tab, text, hideToast, shot } = await openPhone({ isMobile: true });
  await page.goto(app.url);
  const touch = await context.newCDPSession(page), send = (type, points) => touch.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  const order = () => page.evaluate(() => state.categories.map(c => c.id).join());
  // Real touches, so scrolling behaves as it does on a phone. hold is how long the finger rests first.
  const drag = async (id, dy, { hold = 300, shotName } = {}) => {
    const r = await page.locator(`#order li[data-cat=${id}] .grip`).boundingBox(), x = r.x + 30, y = r.y + r.height / 2;
    await send('touchStart', [{ x, y }]);
    await page.waitForTimeout(hold);
    for (let i = 1; i <= 12; i++) await send('touchMove', [{ x, y: y + dy * i / 12 }]);
    if (shotName) await shot(shotName);
    await send('touchEnd', []);
    await page.waitForTimeout(100);
  };
  const start = 'classes,work,relaxing,sleeping';
  await tab('setup');
  await page.setViewportSize({ width: 390, height: 600 });
  await drag('sleeping', -160, { hold: 0 });
  await page.waitForTimeout(400);
  ok('a swipe on the bars scrolls and keeps the order', await order() === start && await page.evaluate(() => view.scrollTop) > 50);
  await page.evaluate(() => { view.scrollTop = 0; });
  await page.setViewportSize(PHONE);
  await page.waitForTimeout(100);
  await drag('classes', 5);
  ok('holding without moving changes nothing', await order() === start && !await page.locator('.dragging').count());
  await drag('sleeping', -160, { shotName: 'reorder' });
  ok('hold and drag moves a row', await order() === 'sleeping,classes,work,relaxing');
  ok('the page stays still while dragging', await page.evaluate(() => view.scrollTop) === 0);
  await drag('sleeping', 60);
  ok('down one', await order() === 'classes,sleeping,work,relaxing');
  await drag('classes', 900);
  ok('dragging past the end', await order() === 'sleeping,work,relaxing,classes');
  await page.click('#toast button');
  ok('undo', await order() === 'classes,sleeping,work,relaxing');
  await page.focus('#order li[data-cat=relaxing] .grip');
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
  const final = 'classes,relaxing,sleeping,work';
  ok('arrow keys', await order() === final);

  // ---- Now screen ----
  await tab('now');
  await page.reload();
  const layout = () => page.evaluate(() => [...document.querySelectorAll('.field')].map(f => f.dataset.cat + Math.round(f.getBoundingClientRect().top)).join());
  const running = () => text('.current .name'), row = id => `.field[data-cat=${id}] .hit`, pause = () => page.waitForTimeout(600); // past the double-tap guard
  const still = await layout();
  ok('order kept after reload', still.replace(/\d/g, '') === final);
  ok('idle panel', await running() === 'Nothing running');
  await page.evaluate(() => document.querySelector('[aria-label="Start Work"]').click());
  ok('a tap right after opening counts, and nothing moves', await running() === 'Work' && await layout() === still);
  await pause();
  await page.dblclick(row('sleeping'));
  ok('a double tap starts it once, and nothing moves', await running() === 'Sleeping' && await layout() === still);
  await hideToast(); await shot('running');
  await pause();
  await page.click(row('sleeping'));
  ok('tapping the running row stops it', await running() === 'Nothing running' && await layout() === still);
  await page.setViewportSize(SMALL_PHONE);
  ok('four categories fit a small phone', await page.evaluate(() => { const f = document.querySelector('.fields'); return f.scrollHeight <= f.clientHeight; }));
  await page.evaluate(() => { for (let i = 0; i < 5; i++) state.categories.push({ ...state.categories[0], id: 'x' + i, name: 'Extra ' + i }); draw(); });
  await page.locator('[aria-label="Start Extra 4"]').scrollIntoViewIfNeeded();
  const scroll = () => page.evaluate(() => document.querySelector('.fields').scrollTop), before = await scroll();
  await pause();
  await page.click('[aria-label="Start Extra 4"]');
  ok('a long list keeps its place under the panel', before > 0 && await scroll() === before && await page.isVisible('#clock'));
}
finish();
