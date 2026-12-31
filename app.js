const L = Logic, KEY = 'hours.v1', BACKUP_KEY = 'hours.lastBackup';
const $ = q => document.querySelector(q);
const view = $('#view'), sheet = $('#sheet'), toast = $('#toast');
let tab = 'now', dayOff = 0, weekOff = 0, toastTimer, drawnDay, archiveOpen = false, openLabels = new Set(), switchedAt = -Infinity;

// ---------- storage ----------
let state = load();
function load() {
  const raw = localStorage.getItem(KEY);
  if (!raw) return L.fresh();
  try { return L.parse(raw); }
  catch { localStorage.setItem(KEY + '.damaged', raw); return L.fresh(); } // keep the original for rescue
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); syncAlerts(); return true; }
  catch { say('Couldn’t save. Free up space on your phone, then try again.'); return false; }
}
// Makes a change, saves it and offers to undo it.
function change(fn, message) {
  const before = JSON.stringify(state);
  const text = fn() || message;
  if (!save()) { state = JSON.parse(before); draw(); return; }
  draw();
  if (text) say(text, () => { state = JSON.parse(before); save(); draw(); });
}

// ---------- formatting ----------
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const time = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const date = (t, o) => new Date(t).toLocaleDateString([], o);
const pad = n => String(n).padStart(2, '0');
function dur(ms) { const m = Math.floor(ms / L.MIN), h = Math.floor(m / 60); return h ? `${h}h ${pad(m % 60)}m` : `${m}m`; }
function clock(ms) { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`; }
const paint = c => `--c:${c};--on:${L.textOn(c)}`;
const local = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function band(from, to, now) {
  const pos = t => (t - from) / (to - from) * 100;
  const parts = L.slices(state, from, to, now).map(x =>
    `<i style="left:${pos(x.from)}%;width:${pos(x.to) - pos(x.from)}%;background:${L.cat(state, x.entry.categoryId).color}"></i>`);
  if (now >= from && now < to) parts.push(`<i class="cursor" style="left:${pos(now)}%"></i>`);
  return `<div class="band" aria-hidden="true">${parts.join('')}</div>`;
}
const ticks = '<div class="ticks" aria-hidden="true"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>';

// ---------- screens ----------
function draw() {
  const now = Date.now();
  drawnDay = L.dayStart(now);
  view.className = tab;
  const listTop = $('.fields')?.scrollTop || 0;
  view.innerHTML = { now: drawNow, day: drawDay, week: drawWeek, setup: drawSetup, review: drawReview }[tab](now);
  document.querySelectorAll('#tabs button').forEach(b =>
    b.dataset.tab === (tab === 'review' ? 'week' : tab) ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  if ($('.fields')) $('.fields').scrollTop = listTop;
}

function drawNow(now) {
  const from = L.dayStart(now), to = L.dayStart(now, 1), sums = L.totals(state, from, to, now), r = L.running(state);
  const active = r && r.categoryId;
  const installHint = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone
    ? '<p class="hint">Add Hours to your Home Screen before you start: tap Share, then Add to Home Screen. The Home Screen app keeps its own data, so anything logged here won’t carry over.</p>' : '';
  // The panel shows what's running and is always there, so the list under it never moves.
  const c = r && L.cat(state, active);
  const panel = r
    ? `<section class="current paint" style="${paint(c.color)}"><button class="hit" data-act="stop" aria-label="Stop ${esc(c.name)}">
        <span class="name">${esc(c.name)}</span><span><span class="clock num" id="clock">${clock(now - r.start)}</span><br>Since ${time(r.start)}. Tap to stop.</span></button>
        <button class="fix" data-act="edit" data-id="${esc(r.id)}">Change start</button>${quickLabels(r)}</section>`
    : '<section class="current idle"><p class="name">Nothing running</p><p>Tap a category to start it.</p></section>';
  const row = x => `<div class="field paint" data-cat="${esc(x.id)}" style="${paint(x.color)}"><button class="hit" ${x.id === active
      ? `data-act="stop" aria-label="${esc(x.name)}, running. Tap to stop."`
      : `data-act="start" data-id="${esc(x.id)}" aria-label="Start ${esc(x.name)}"`}>
      <span class="name">${esc(x.name)}</span><span class="num">${x.id === active ? 'Running' : sums[x.id] ? dur(sums[x.id]) + ' today' : ''}</span></button></div>`;
  return `<div class="today"><div class="top"><h1>${date(now, { weekday: 'long' })}</h1><span class="soft">${date(now, { day: 'numeric', month: 'long' })}</span></div>
    <div id="today-band">${band(from, to, now)}</div>${ticks}</div>${installHint}${panel}
    <div class="fields">${state.categories.filter(x => !x.archived).map(row).join('')}</div>`;
}

// Under the running timer: labels chosen for this category, then all-category labels it has used or that are still new.
function quickLabels(r) {
  const names = L.rankLabels(state, r.categoryId, r.id).filter(l => l.chosen || (l.any && (l.here || !l.all))).slice(0, 12).map(l => l.name);
  for (const l of r.labels) if (!names.includes(l)) names.push(l);
  return `<div class="quick" role="group" aria-label="Labels"><button class="tag add" data-act="label-running">Add label</button>${names.map(l =>
    `<button class="tag" data-act="toggle-label" data-label="${esc(l)}" aria-pressed="${r.labels.includes(l)}">${esc(l)}</button>`).join('')}</div>`;
}

function drawDay(now) {
  const from = L.dayStart(now, dayOff), to = L.dayStart(now, dayOff + 1), end = Math.min(to, now);
  const items = [], gap = (a, b) => { if (b - a >= 5 * L.MIN) items.push({ gap: true, from: a, to: b }); };
  let at = from;
  for (const x of L.slices(state, from, to, now)) { gap(at, x.from); items.push(x); at = Math.max(at, x.to); }
  gap(at, end);
  const title = dayOff === 0 ? 'Today' : dayOff === -1 ? 'Yesterday' : date(from, { weekday: 'long' });
  return `<div class="head"><div><h1>${title}</h1><span class="soft">${date(from, { day: 'numeric', month: 'long', year: 'numeric' })}</span></div>
    <div class="step"><button data-act="day" data-by="-1" aria-label="Previous day">‹</button><button data-act="day" data-by="1" aria-label="Next day" ${dayOff >= 0 ? 'disabled' : ''}>›</button></div></div>
    ${band(from, to, now)}${ticks}
    <ol class="log">${items.map(x => {
      const h = Math.round(Math.min(150, Math.max(56, (x.to - x.from) / L.HOUR * 26)));
      if (x.gap) return `<li class="gap"><button style="min-height:${Math.min(h, 72)}px" data-act="fill" data-from="${x.from}" data-to="${x.to}"><span class="bar"></span><span class="body"><span>Nothing logged. Tap to fill in.</span><span class="num">${dur(x.to - x.from)}</span></span></button></li>`;
      const e = x.entry, c = L.cat(state, e.categoryId);
      return `<li><button style="min-height:${h}px" data-act="edit" data-id="${esc(e.id)}"><span class="bar" style="background:${c.color}"></span><span class="body"><span><strong>${esc(c.name)}</strong><span class="soft small num">${time(e.start)} to ${e.end ? time(e.end) : 'now'}</span>${e.labels.length ? `<span class="tags">${e.labels.map(l => `<span>${esc(l)}</span>`).join('')}</span>` : ''}${e.note ? `<span class="small note">${esc(e.note)}</span>` : ''}</span><span class="num">${dur(x.to - x.from)}</span></span></button></li>`;
    }).join('')}</ol>
    <button class="btn" data-act="add">Add entry</button>`;
}

function drawWeek(now) {
  const from = L.weekStart(now, weekOff), to = L.weekStart(now, weekOff + 1), sums = L.totals(state, from, to, now), byLabel = L.labelTotals(state, from, to, now);
  const cats = state.categories.filter(c => !c.archived || sums[c.id]);
  const days = [0, 1, 2, 3, 4, 5, 6].map(i => L.dayStart(from, i));
  const range = `${date(from, { day: 'numeric', month: 'short' })} to ${date(days[6], { day: 'numeric', month: 'short' })}`;
  return `<div class="head"><div><h1>${weekOff === 0 ? 'This week' : weekOff === -1 ? 'Last week' : range}</h1>${weekOff > -2 ? `<span class="soft">${range}</span>` : ''}</div>
    <div class="step"><button data-act="week" data-by="-1" aria-label="Previous week">‹</button><button data-act="week" data-by="1" aria-label="Next week" ${weekOff >= 0 ? 'disabled' : ''}>›</button></div></div>
    <div class="weekband">${days.map(d => `<button data-act="open-day" data-day="${d}" ${d > now ? 'disabled' : ''} aria-label="Open ${date(d, { weekday: 'long' })}">${date(d, { weekday: 'short' })}</button>${band(d, L.dayStart(d, 1), now)}`).join('')}<span></span>${ticks}</div>
    <div class="btns"><button class="btn" data-act="review">Review ${weekOff === 0 ? 'this' : 'that'} week</button></div>
    <h2>Totals</h2><ul class="totals">${cats.map(c => {
      const t = sums[c.id] || 0, g = c.goalHours, share = g ? t / (g * L.HOUR) : t / (to - from);
      return `<li><div class="row"><strong>${esc(c.name)}</strong><span class="num">${dur(t)}${g ? ` of ${g}h` : ''}</span></div><div class="meter" aria-hidden="true"><i style="width:${Math.min(100, share * 100)}%;background:${c.color}"></i></div>${labelRows(byLabel[c.id])}</li>`;
    }).join('')}</ul>
    <p class="soft small">${cats.some(c => c.goalHours) ? 'Bars show progress towards your goal, or share of the whole week where there’s no goal.' : 'Bars show share of the whole week. Set weekly goals in Setup.'}${state.entries.some(e => e.labels.length > 1) ? ' An entry with two labels counts under both, so labels can add up to more than the category.' : ''}</p>`;
}
function labelRows(m) {
  if (!m || (m.size === 1 && m.has(null))) return '';
  const rows = [...m].sort((a, b) => (a[0] === null) - (b[0] === null) || b[1] - a[1]);
  return `<ul class="by-label">${rows.map(([l, t]) => `<li><span>${l === null ? 'No label' : esc(l)}</span><span class="num">${dur(t)}</span></li>`).join('')}</ul>`;
}

function drawSetup() {
  const last = Number(localStorage.getItem(BACKUP_KEY));
  const row = c => `<li class="split" data-cat="${esc(c.id)}"><button data-act="cat" data-id="${esc(c.id)}"><span class="chip" style="background:${c.color}"></span><span class="name">${esc(c.name)}</span><span class="soft small">${c.goalHours ? `${c.goalHours}h a week` : 'No goal'}</span></button><button class="grip" aria-label="Move ${esc(c.name)}. Hold and drag, or use the up and down arrow keys."></button></li>`;
  const archived = state.categories.filter(c => c.archived);
  const archivedRow = c => `<li class="split"><button data-act="cat" data-id="${esc(c.id)}"><span class="chip" style="background:${c.color}"></span><span class="name">${esc(c.name)}</span></button><button class="restore" data-act="archive" data-id="${esc(c.id)}" aria-label="Restore ${esc(c.name)}">Restore</button></li>`;
  return `<h1>Setup</h1><h2>Categories</h2><ul class="cats" id="order">${state.categories.filter(c => !c.archived).map(row).join('')}</ul>
    ${archived.length ? `<details id="archived" ${archiveOpen ? 'open' : ''}><summary>Archived <span class="soft">${archived.length}</span></summary><ul class="cats">${archived.map(archivedRow).join('')}</ul></details>` : ''}
    <div class="btns"><button class="btn" data-act="new-cat">Add category</button></div>
    <h2>Labels</h2>${state.labels.length ? `<p class="soft small">Open a label to choose which categories it’s for.</p>${state.labels.map(labelRow).join('')}` : '<p class="soft">Use labels to say what an entry was for, like a course or a type of work. You can choose which categories each one is for.</p>'}
    <div class="btns"><button class="btn" data-act="new-label">Add label</button></div>
    ${alertsSection()}
    <h2>Backup</h2><p>Your data is only on this phone. Save a backup to Files or iCloud now and then.</p>
    <p class="soft small">${last ? `Last backup ${date(last, { day: 'numeric', month: 'long', year: 'numeric' })}` : 'No backup yet'}</p>
    <div class="btns"><button class="btn main" data-act="backup">Save backup</button><button class="btn" data-act="restore">Restore backup</button><button class="btn" data-act="csv">Export spreadsheet</button></div>`;
}

// A label in Setup. It opens to show the categories it can be used with.
function labelRow(l) {
  const n = state.entries.filter(e => e.labels.includes(l.name)).length;
  const names = state.categories.filter(c => l.categories.includes(c.id)).map(c => c.name).join(', ');
  const option = (cid, name, on, color) => `<button class="tag" data-act="label-cat" data-label="${esc(l.name)}" data-id="${esc(cid)}" aria-pressed="${on}">${color ? `<span class="dot" style="background:${color}"></span>` : ''}${esc(name)}</button>`;
  return `<details class="label" data-label="${esc(l.name)}" ${openLabels.has(l.name) ? 'open' : ''}><summary><span class="name">${esc(l.name)}</span><span class="soft small where">${names ? esc(names) : 'All categories'}</span></summary>
    <div class="options" role="group" aria-label="Categories for ${esc(l.name)}">${option('', 'All categories', !l.categories.length)}${state.categories.filter(c => !c.archived || l.categories.includes(c.id)).map(c => option(c.id, c.name, l.categories.includes(c.id), c.color)).join('')}</div>
    <div class="foot"><span class="soft small">${n === 1 ? 'Used in 1 entry' : `Used in ${n} entries`}</span><button class="link" data-act="label" data-label="${esc(l.name)}">Rename or delete</button></div></details>`;
}

// ---------- sheets ----------
function openSheet(html, onSubmit, onReady) {
  sheet.innerHTML = `<form method="dialog" novalidate>${html}</form>`;
  const form = sheet.firstElementChild;
  form.onsubmit = ev => { ev.preventDefault(); onSubmit(form); };
  sheet.showModal();
  if (onReady) onReady(form);
}
const cancel = '<button type="button" class="btn" data-act="close">Cancel</button>';

// A set of labels to tick, with a box for adding new ones.
const tick = (l, on) => `<label class="tick"><input type="checkbox" name="label" value="${esc(l)}" ${on ? 'checked' : ''}><span class="tag">${esc(l)}</span></label>`;
function labelPicker(entry) {
  return `<fieldset class="picker"><legend>Labels</legend><div class="ticks-row mine">${L.rankLabels(state, entry.categoryId, entry.id).map(l => tick(l.name, entry.labels.includes(l.name))).join('')}</div>
    <details class="others"><summary>Labels for other categories</summary><div class="ticks-row"></div></details>
    <div class="new-label"><input name="newLabel" maxlength="30" placeholder="New label" aria-label="New label" autocapitalize="words" enterkeyhint="done"><button type="button" class="btn" data-act="pick-new">Add</button></div></fieldset>`;
}
// Sorts the labels into this category's own and the rest. Ticked ones always stay in view.
function arrange(form, categoryId) {
  const fits = new Map(L.rankLabels(state, categoryId).map(l => [l.name, l.chosen || l.any]));
  const mine = form.querySelector('.mine'), others = form.querySelector('.others'), rest = others.querySelector('.ticks-row');
  const ticks = new Map([...form.querySelectorAll('.tick')].map(t => [t.firstElementChild.value, t]));
  for (const name of [...fits.keys(), ...[...ticks.keys()].filter(k => !fits.has(k))]) {
    const t = ticks.get(name);
    if (t) (fits.get(name) === false && !t.firstElementChild.checked ? rest : mine).append(t);
  }
  others.hidden = !rest.children.length;
}
function wirePicker(form, categoryId) {
  arrange(form, categoryId);
  if (form.cat) form.cat.onchange = () => arrange(form, form.cat.value);
  form.newLabel.onkeydown = ev => { if (ev.key === 'Enter' && form.newLabel.value.trim()) { ev.preventDefault(); acts['pick-new'](); } };
}
// Includes text still sitting in the box, so a label isn't lost if Add wasn't tapped.
const picked = f => [...f.querySelectorAll('[name=label]:checked')].map(x => x.value).concat(f.newLabel.value.trim() ? [f.newLabel.value] : []);
// A label made while logging starts out belonging to that category.
const storeLabels = (list, categoryId) => [...new Set(list.map(l => L.addLabel(state, l, [categoryId])))];

function runningLabelSheet(r) {
  openSheet(`<h2>Labels for ${esc(L.cat(state, r.categoryId).name)}</h2>${labelPicker(r).replace('<legend>', '<legend hidden>')}
    <div class="btns"><button class="btn main">Save labels</button>${cancel}</div>`,
  f => {
    const list = picked(f);
    sheet.close();
    change(() => { const e = state.entries.find(x => x.id === r.id); if (e) e.labels = storeLabels(list, e.categoryId); }, 'Labels saved');
  }, f => wirePicker(f, r.categoryId));
}

function labelSheet(name) {
  openSheet(`<h2>${name ? 'Edit label' : 'Add label'}</h2><label>Name<input name="name" maxlength="30" autocapitalize="words" value="${esc(name || '')}"></label>
    <p class="msg" role="alert"></p>
    <div class="btns"><button class="btn main">Save label</button>${cancel}${name ? `<button type="button" class="btn danger" data-act="delete-label" data-label="${esc(name)}">Delete label</button>` : ''}</div>`,
  f => {
    const next = f.name.value.trim(), msg = f.querySelector('.msg'), main = f.querySelector('.main');
    if (!next) { msg.className = 'msg bad'; msg.textContent = 'Give the label a name.'; return; }
    const twin = state.labels.map(l => l.name).find(l => l !== name && l.toLowerCase() === next.toLowerCase());
    if (twin && !name) { msg.className = 'msg bad'; msg.textContent = `You already have a label called ${twin}.`; return; }
    if (twin && main.dataset.twin !== twin) {
      main.dataset.twin = twin; main.textContent = 'Merge labels'; msg.className = 'msg';
      msg.textContent = `You already have ${twin}. Merging moves every ${name} entry to it.`;
      return;
    }
    sheet.close();
    change(() => {
      const wasOpen = openLabels.delete(name);
      if (name) L.renameLabel(state, name, next);
      const saved = name ? twin || state.labels.find(l => l.name.toLowerCase() === next.replace(/\s+/g, ' ').toLowerCase()).name : L.addLabel(state, next);
      if (!name || wasOpen) openLabels.add(saved); // a new label opens so its categories can be picked
    }, twin ? 'Labels merged' : 'Label saved');
  });
}

function entrySheet(entry, isNew) {
  const live = entry.end === null;
  const options = state.categories.filter(c => !c.archived || c.id === entry.categoryId)
    .map(c => `<option value="${esc(c.id)}" ${c.id === entry.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  let confirmed = '';
  openSheet(`<h2>${isNew ? 'Add entry' : live ? 'Edit running entry' : 'Edit entry'}</h2>
    <label>Category<select name="cat">${options}</select></label>
    <label>Start<input type="datetime-local" name="start" value="${local(entry.start)}"></label>
    ${live ? '' : `<label>End<input type="datetime-local" name="end" value="${local(entry.end)}"></label>`}
    ${labelPicker(entry)}
    <label>Note<input name="note" maxlength="200" value="${esc(entry.note)}"></label>
    <p class="msg" role="alert"></p>
    <div class="btns"><button class="btn main">Save entry</button>${cancel}${isNew ? '' : `<button type="button" class="btn danger" data-act="delete" data-id="${esc(entry.id)}">Delete entry</button>`}</div>`,
  f => {
    const now = Date.now(), msg = f.querySelector('.msg'), fail = t => { msg.className = 'msg bad'; msg.textContent = t; };
    // Keep the stored seconds when a time wasn't touched.
    const read = (field, old) => f[field].value === local(old) ? old : new Date(f[field].value).getTime();
    const start = read('start', entry.start), end = live ? null : read('end', entry.end);
    if (!Number.isFinite(start) || (!live && !Number.isFinite(end))) return fail('Fill in both the date and the time.');
    if (start > now || end > now) return fail('Times can’t be in the future.');
    if (!live && end - start < L.MIN) return fail('The end has to be after the start.');
    const next = { ...entry, categoryId: f.cat.value, start, end, note: f.note.value.trim() };
    const hits = L.overlaps(state, next, now), key = `${start}/${end}`;
    if (hits.length && confirmed !== key) {
      confirmed = key;
      const names = hits.slice(0, 3).map(o => `${L.cat(state, o.categoryId).name} (${time(o.start)} to ${o.end ? time(o.end) : 'now'})`).join(', ');
      msg.className = 'msg';
      msg.textContent = `This overlaps ${names}${hits.length > 3 ? ` and ${hits.length - 3} more` : ''}. Saving will trim what overlaps.`;
      f.querySelector('.main').textContent = 'Save and trim';
      return;
    }
    const list = picked(f);
    sheet.close();
    change(() => { next.labels = storeLabels(list, next.categoryId); L.put(state, next, now); }, 'Entry saved');
  }, f => wirePicker(f, entry.categoryId));
}

function catSheet(c) {
  const isNew = !c;
  const used = new Set(state.categories.map(x => x.color));
  c = c || { id: L.id(), name: '', color: L.COLORS.find(x => !used.has(x)) || L.COLORS[4], goalHours: null, alertHours: 3, archived: false };
  openSheet(`<h2>${isNew ? 'Add category' : 'Edit category'}</h2>
    <label>Name<input name="name" maxlength="30" value="${esc(c.name)}"></label>
    <fieldset class="mixer"><legend>Colour</legend><div class="preview paint" aria-hidden="true"></div>
      ${['Red', 'Green', 'Blue'].map((n, i) => `<div class="channel"><span>${n}</span><input type="range" min="0" max="255" value="${L.toRgb(c.color)[i]}" aria-label="${n} slider"><input class="num" inputmode="numeric" maxlength="3" value="${L.toRgb(c.color)[i]}" aria-label="${n} value, 0 to 255"></div>`).join('')}</fieldset>
    <label>Weekly goal in hours (optional)<input name="goal" inputmode="decimal" value="${c.goalHours ?? ''}"></label>
    <label>Ask if it’s still going after, in hours (optional)<input name="alert" inputmode="decimal" value="${c.alertHours ?? ''}"></label>
    <p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn main">Save category</button>${cancel}${isNew ? '' : `<button type="button" class="btn" data-act="archive" data-id="${esc(c.id)}">${c.archived ? 'Restore category' : 'Archive category'}</button>`}</div>`,
  f => {
    const name = f.name.value.trim(), raw = f.goal.value.trim().replace(',', '.'), goal = raw ? Number(raw) : null;
    const rawAlert = f.alert.value.trim().replace(',', '.'), alertHours = rawAlert ? Number(rawAlert) : null;
    const msg = f.querySelector('.msg');
    if (!name) return msg.textContent = 'Give the category a name.';
    const rgb = mixerValue(f);
    if (!rgb) return msg.textContent = 'Red, green and blue each need a whole number from 0 to 255.';
    if (goal !== null && !(goal > 0 && goal <= 168)) return msg.textContent = 'Enter a goal between 0 and 168 hours, or leave it empty.';
    if (alertHours !== null && !(alertHours >= 0.1 && alertHours <= 48)) return msg.textContent = 'Enter a limit between 0.1 and 48 hours, or leave it empty for none.';
    sheet.close();
    change(() => {
      const next = { ...c, name, color: L.toHex(rgb), goalHours: goal, alertHours };
      if (isNew) state.categories.push(next); else state.categories = state.categories.map(x => x.id === c.id ? next : x);
    }, 'Category saved');
  }, wireMixer);
}

// ---------- colour sliders ----------
const channels = f => [...f.querySelectorAll('.channel')].map(x => ({ slider: x.children[1], box: x.children[2] }));
function mixerValue(f) {
  const v = channels(f).map(c => c.box.value.trim());
  return v.every(x => /^\d{1,3}$/.test(x) && +x <= 255) ? v.map(Number) : null;
}
function wireMixer(f) {
  const cs = channels(f), preview = f.querySelector('.preview');
  const show = () => {
    const rgb = cs.map(c => +c.slider.value);
    preview.style.cssText = paint(L.toHex(rgb));
    preview.textContent = f.name.value.trim() || 'Category';
    // Each track shows what moving that slider would do.
    cs.forEach((c, i) => {
      const at = v => `rgb(${rgb.map((x, j) => j === i ? v : x).join(',')})`;
      c.slider.style.setProperty('--track-fill', `linear-gradient(90deg, ${at(0)}, ${at(255)})`);
    });
  };
  cs.forEach(({ slider, box }) => {
    slider.oninput = () => { box.value = slider.value; show(); };
    box.oninput = () => { if (/^\d{1,3}$/.test(box.value.trim()) && +box.value <= 255) { slider.value = +box.value; show(); } };
    box.onfocus = () => box.select();
  });
  f.name.oninput = show;
  show();
}

// ---------- backup ----------
async function share(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}
const stamp = () => local(Date.now()).slice(0, 10);

$('#restore-file').onchange = async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  let next;
  try { next = L.parse(await file.text()); } catch (e) { return say(e.message); }
  openSheet(`<h2>Restore this backup?</h2><p>It has ${next.entries.length} entries. It will replace the ${state.entries.length} entries on this phone.</p>
    <div class="btns"><button class="btn main">Restore backup</button>${cancel}</div>`,
  () => { sheet.close(); change(() => { state = next; }, 'Backup restored'); });
};

// ---------- events ----------
function say(text, undo) {
  clearTimeout(toastTimer);
  toast.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Undo</button>' : ''}`;
  if (undo) toast.lastElementChild.onclick = () => { toast.hidden = true; undo(); };
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, undo ? 8000 : 6000);
}
const stopText = s => s && (s.dropped ? `${L.cat(state, s.entry.categoryId).name} ran under a minute, so it wasn’t saved` : `${L.cat(state, s.entry.categoryId).name} saved, ${dur(s.entry.end - s.entry.start)}`);

// Ignores the second half of a double tap, which would undo or replace the first.
function switchTo(fn) {
  if (performance.now() - switchedAt < 500) return;
  change(fn);
  switchedAt = performance.now();
}

const acts = {
  ...alertActs,
  start: d => switchTo(() => stopText(L.start(state, d.id, Date.now()))),
  stop: () => switchTo(() => stopText(L.stop(state, Date.now()))),
  edit: d => { const e = state.entries.find(x => x.id === d.id); if (e) entrySheet(e, false); },
  delete: d => { sheet.close(); change(() => { state.entries = state.entries.filter(e => e.id !== d.id); }, 'Entry deleted'); },
  fill: d => entrySheet(L.newEntry(firstCat(), +d.from, +d.to), true),
  add: () => {
    const now = Date.now(), end = dayOff === 0 ? now : L.dayStart(now, dayOff) + 12 * L.HOUR;
    entrySheet(L.newEntry(firstCat(), end - L.HOUR, end), true);
  },
  day: d => { dayOff = Math.min(0, dayOff + +d.by); draw(); },
  week: d => { weekOff = Math.min(0, weekOff + +d.by); draw(); },
  'open-day': d => { dayOff = Math.round((+d.day - L.dayStart(Date.now())) / (24 * L.HOUR)); go('day'); },
  cat: d => catSheet(L.cat(state, d.id)),
  'new-cat': () => catSheet(null),
  archive: d => {
    const c = L.cat(state, d.id);
    if (!c.archived && state.categories.filter(x => !x.archived).length === 1) {
      sheet.querySelector('.msg').textContent = 'Keep at least one category that isn’t archived.'; return;
    }
    sheet.close();
    change(() => { c.archived = !c.archived; }, c.archived ? `${c.name} restored` : `${c.name} archived. Its entries are kept`);
  },
  'toggle-label': d => {
    const r = L.running(state), row = $('.quick'), x = row ? row.scrollLeft : 0;
    if (!r) return;
    r.labels = r.labels.includes(d.label) ? r.labels.filter(l => l !== d.label) : [...r.labels, d.label];
    save(); draw();
    $('.quick').scrollLeft = x;
    [...document.querySelectorAll('.quick .tag')].find(b => b.dataset.label === d.label)?.focus({ preventScroll: true });
  },
  'label-cat': d => {
    L.toggleLabelCategory(state, d.label, d.id);
    save(); draw();
    [...document.querySelectorAll('.options .tag')].find(b => b.dataset.label === d.label && b.dataset.id === d.id)?.focus({ preventScroll: true });
  },
  'label-running': () => { const r = L.running(state); if (r) runningLabelSheet(r); },
  'pick-new': () => {
    const f = sheet.firstElementChild, v = f.newLabel.value.replace(/\s+/g, ' ').trim();
    if (!v) return f.newLabel.focus();
    const old = [...f.querySelectorAll('[name=label]')].find(x => x.value.toLowerCase() === v.toLowerCase());
    if (old) { old.checked = true; f.querySelector('.mine').append(old.parentElement); } else f.querySelector('.mine').insertAdjacentHTML('beforeend', tick(v, true));
    f.newLabel.value = '';
  },
  label: d => labelSheet(d.label),
  'new-label': () => labelSheet(null),
  'delete-label': d => { sheet.close(); change(() => L.deleteLabel(state, d.label), 'Label deleted. Its entries are kept'); },
  close: () => sheet.close(),
  backup: async () => {
    if (await share(`hours-backup-${stamp()}.json`, JSON.stringify(state, null, 2), 'application/json')) { localStorage.setItem(BACKUP_KEY, Date.now()); draw(); }
  },
  csv: () => share(`hours-${stamp()}.csv`, L.csv(state), 'text/csv'),
  restore: () => $('#restore-file').click(),
};
const firstCat = () => state.categories.find(c => !c.archived).id;
function go(t) { tab = t; draw(); view.scrollTop = 0; if (t === 'setup') loadPeople(); }

document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act], [data-tab]');
  if (!b || b.disabled) return;
  if (b.dataset.tab) {
    if (b.dataset.tab === 'day') dayOff = 0;
    if (b.dataset.tab === 'week') weekOff = 0;
    return go(b.dataset.tab);
  }
  acts[b.dataset.act](b.dataset, b);
});

// ---------- reordering ----------
function saveOrder() {
  const ids = [...document.querySelectorAll('#order > li')].map(li => li.dataset.cat);
  if (ids.every((x, i) => state.categories[i] && state.categories[i].id === x)) return;
  change(() => L.reorder(state, ids), 'Order saved');
}
// By touch, a row is picked up by holding its bars still for a moment. A swipe that starts there scrolls as usual.
const HOLD = 200, SLOP = 8;
let holding = null; // the row being dragged
view.addEventListener('pointerdown', ev => {
  const grip = ev.target.closest('.grip');
  if (!grip || !ev.isPrimary || ev.button || holding) return;
  const li = grip.closest('li');
  let from = ev.clientY;
  const lift = () => { holding = li; li.classList.add('dragging'); };
  const wait = ev.pointerType === 'mouse' ? lift() : setTimeout(lift, HOLD);
  const move = e => {
    if (e.pointerId !== ev.pointerId) return;
    if (holding !== li) { if (Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) > SLOP) end(e); return; }
    // Move the neighbours around the held row. The held row stays put in the page, or the touch would be lost.
    for (;;) {
      const prev = li.previousElementSibling, next = li.nextElementSibling, by = e.clientY - from;
      if (next && by > next.offsetHeight / 2) { from += next.offsetHeight; li.before(next); }
      else if (prev && by < -prev.offsetHeight / 2) { from -= prev.offsetHeight; li.after(prev); }
      else { li.style.transform = `translateY(${by}px)`; break; }
    }
  };
  const end = e => {
    if (e.pointerId !== ev.pointerId) return;
    clearTimeout(wait);
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    if (holding !== li) return;
    holding = null;
    li.classList.remove('dragging'); li.style.transform = '';
    saveOrder();
  };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
});
// Keeps the page still while a row is held. It has to be in place before the touch starts.
view.addEventListener('touchmove', ev => { if (holding) ev.preventDefault(); }, { passive: false });
view.addEventListener('contextmenu', ev => { if (ev.target.closest('.grip')) ev.preventDefault(); });
view.addEventListener('keydown', ev => {
  const grip = ev.target.closest('.grip');
  if (!grip || !['ArrowUp', 'ArrowDown'].includes(ev.key)) return;
  ev.preventDefault();
  const li = grip.closest('li'), id = li.dataset.cat, up = ev.key === 'ArrowUp';
  const other = up ? li.previousElementSibling : li.nextElementSibling;
  if (!other) return;
  if (up) li.after(other); else li.before(other);
  saveOrder();
  [...document.querySelectorAll('#order > li')].find(x => x.dataset.cat === id).querySelector('.grip').focus();
});

// Remembers which lists are open when the screen redraws. (toggle doesn't bubble.)
view.addEventListener('toggle', ev => { if (ev.target.id === 'archived') archiveOpen = ev.target.open;
  const name = ev.target.dataset.label;
  if (name && ev.target.isConnected) ev.target.open ? openLabels.add(name) : openLabels.delete(name);
}, true);

// The clock is worked out from the saved start time, so closing the app never loses time.
setInterval(() => {
  const now = Date.now();
  if (L.dayStart(now) !== drawnDay && !document.activeElement?.dataset.note) return draw();
  const r = L.running(state), el = $('#clock');
  if (r && el) el.textContent = clock(now - r.start);
  if (el && now % L.MIN < 1000) $('#today-band').innerHTML = band(L.dayStart(now), L.dayStart(now, 1), now);
}, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  syncAlerts(true);
  if (sheet.open) return;
  if (!document.activeElement?.dataset.note) draw(); // don't interrupt a note being written
  checkTimer();
});
window.addEventListener('storage', ev => { if (ev.key === KEY) { state = load(); draw(); } });

if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
draw();
startAlerts();
