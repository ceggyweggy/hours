// Alerts: keeps the server told about the running timer, asks about timers that ran long,
// and shows the weekly review. Loaded before app.js, which it relies on once things are running.
//
// Kept on this phone, outside backups because it holds the passcode:
// { url, passcode, key, on, owner, review: { on, day, time } }
// passcode is the owner's passcode, or the code from an invite link.
const ALERTS_KEY = 'hours.alerts', CHECKED_KEY = 'hours.checked', AGAIN_AFTER = 2 * Logic.HOUR;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let alerts = readAlerts(), alertsProblem = '', reviewAt = null, people = null;

function readAlerts() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(ALERTS_KEY)) || {}; } catch { /* start again */ }
  return { url: '', passcode: '', key: '', on: false, ...saved, review: { on: true, day: 0, time: '19:00', ...saved.review } };
}
function saveAlerts() { localStorage.setItem(ALERTS_KEY, JSON.stringify(alerts)); }

// ---------- server ----------
async function server(path, body, to = alerts) {
  const res = await fetch(to.url + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), keepalive: true, // finishes even if the app is closed
    headers: { Authorization: 'Bearer ' + encodeURIComponent(to.passcode), ...(body && { 'Content-Type': 'application/json' }) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || String(res.status)), { status: res.status });
  return data;
}
function explain(e) {
  if (e.message === 'invite') return 'This invite no longer works. Ask the person who invited you for a new link.';
  if (e.status === 401) return 'The passcode doesn’t match the one on your server.';
  if (e.message === 'full') return 'You’ve reached 100 people. Remove someone first.';
  if (e.status === 503) return 'Your server has no passcode yet. Set one with wrangler secret put PASSCODE.';
  if (e.status) return `The server gave an error (${e.message}).`;
  return navigator.onLine ? 'Couldn’t reach the alert server. Try again in a few minutes.' : 'You’re offline. Alerts will update when you’re back online.';
}

function snapshot() {
  const r = L.running(state), c = r && L.cat(state, r.categoryId), [hour, minute] = alerts.review.time.split(':').map(Number);
  return {
    timer: c && c.alertHours ? { id: r.id, name: c.name, start: r.start, limitMinutes: c.alertHours * 60 } : null,
    review: alerts.review.on ? { day: alerts.review.day, hour, minute, tz: Intl.DateTimeFormat().resolvedOptions().timeZone } : null,
  };
}

// Sends the current picture. One request at a time, so an older one can never land last.
let sending = false, sentLast = '';
async function syncAlerts(force = false) {
  if (!alerts.on) return;
  if (force) sentLast = '';
  if (sending) return;
  sending = true;
  const before = alertsProblem;
  try {
    for (;;) {
      const now = snapshot(), text = JSON.stringify(now);
      if (text === sentLast || !alerts.on) break;
      const subscription = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if (!subscription || Notification.permission !== 'granted') {
        alerts.on = false; saveAlerts(); alertsProblem = 'Alerts were turned off on this phone. Turn them on again to keep getting them.';
        break;
      }
      const { key, owner, problem } = await server('/sync', { subscription, ...now });
      if (alerts.owner !== !!owner) { alerts.owner = !!owner; saveAlerts(); if (owner) loadPeople(); }
      if (key !== alerts.key) { // the server was set up again, so this phone has to sign up again too
        await subscription.unsubscribe();
        alerts.on = false; alerts.key = key; saveAlerts(); alertsProblem = 'The alert server was reset. Turn alerts on again.';
        break;
      }
      sentLast = text; alertsProblem = problem ? `The last alert couldn’t be delivered (${problem}).` : '';
    }
  } catch (e) { alertsProblem = explain(e); }
  sending = false;
  if (alertsProblem !== before && tab === 'setup' && !sheet.open) draw();
}

// ---------- Setup ----------
function alertsSection() {
  const head = '<h2>Alerts</h2>', problem = alertsProblem ? `<p class="msg bad" role="alert">${esc(alertsProblem)}</p>` : '';
  if (!('PushManager' in window) || !('Notification' in window))
    return `${head}<p class="soft">Alerts work in the Home Screen app on iOS 16.4 or later.</p>`;
  if (!alerts.key) return `${head}<p>Get an alert when a timer runs long, and when it’s time to review your week.</p>${problem}
    <div class="btns"><button class="btn" data-act="alerts-connect">Connect alerts</button></div>`;
  if (!alerts.on) return `${head}<p>You’re connected. Turn on alerts to start getting them.</p>${problem}
    <div class="btns"><button class="btn main" data-act="alerts-on">Turn on alerts</button><button class="btn" data-act="alerts-connect">Change connection</button></div>${sharingSection()}`;
  return `${head}<p>You’ll get an alert when a timer passes its category’s limit, and one more 2 hours later. Tap a category to change its limit.</p>${problem}
    <label class="switch"><input type="checkbox" data-review="on" ${alerts.review.on ? 'checked' : ''}><span>Weekly review alert</span></label>
    ${alerts.review.on ? `<div class="pair"><label>Day<select data-review="day">${DAYS.map((d, i) => `<option value="${i}" ${i === alerts.review.day ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
      <label>Time<input type="time" data-review="time" value="${esc(alerts.review.time)}"></label></div>` : ''}
    <div class="btns"><button class="btn" data-act="alerts-test">Send test alert</button><button class="btn danger" data-act="alerts-off">Turn off alerts</button></div>${sharingSection()}`;
}

// ---------- sharing (owner only) ----------
const inviteLink = (url, code) => `${location.origin}${location.pathname}#invite=${encodeURIComponent(url)}&code=${code}`;
// Finds an invite in a link, or in a whole message that has one in it.
function readInvite(text) {
  const [, part] = String(text).match(/#(invite=\S+)/) || [], q = new URLSearchParams(part), code = q.get('code');
  if (!/^[\w-]{12}\.[\w-]{32}/.test(code || '')) return null;
  try {
    const url = new URL(q.get('invite'));
    if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') return null;
    return { url: url.origin, passcode: code.slice(0, 45) };
  } catch { return null; }
}
function sharingSection() {
  if (!alerts.owner) return '';
  const status = { true: 'Alerts on', false: 'Alerts off', null: 'Not set up yet' };
  return `<h2>Sharing</h2><p>Invite people to get alerts through your server. Each person has their own link, and you only see their name and whether alerts are on.</p>
    ${people?.length ? `<ul class="cats">${people.map(p => `<li><button data-act="person" data-id="${esc(p.id)}"><span class="name">${esc(p.name)}</span><span class="soft small">${status[p.on]}</span></button></li>`).join('')}</ul>` : ''}
    <div class="btns"><button class="btn" data-act="invite">Invite someone</button></div>`;
}
async function loadPeople() {
  if (!alerts.owner) return;
  try {
    const next = (await server('/people')).people, changed = JSON.stringify(next) !== JSON.stringify(people);
    people = next;
    if (changed && tab === 'setup' && !sheet.open) draw();
  } catch { /* the list shows next time */ }
}
// Runs a server request from a sheet, showing any problem there.
async function fromSheet(button, run) {
  const msg = sheet.querySelector('.msg');
  button.disabled = true; msg.textContent = '';
  try { await run(); } catch (e) { msg.textContent = explain(e); button.disabled = false; }
}
function inviteSheet() {
  openSheet(`<h2>Invite someone</h2><label>Their name<input name="name" maxlength="30" autocapitalize="words" autocomplete="off"></label><p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn main">Create link</button>${cancel}</div>`,
  f => {
    const name = f.name.value.trim();
    if (!name) return f.querySelector('.msg').textContent = 'Enter a name, so you can tell people apart.';
    return fromSheet(f.querySelector('.main'), async () => { const { code } = await server('/people', { name }); linkSheet(name, code); });
  });
}
function linkSheet(name, code) {
  sheet.close();
  loadPeople();
  openSheet(`<h2>Link for ${esc(name)}</h2><p>Send this only to ${esc(name)}. It works for one person, and you won’t be able to see it again.</p>
    <label>Invite link<input name="link" readonly value="${esc(inviteLink(alerts.url, code))}"></label><p class="msg" role="status"></p>
    <div class="btns">${navigator.share ? '<button type="button" class="btn main" data-act="invite-share">Share link</button>' : ''}<button type="button" class="btn" data-act="invite-copy">Copy link</button><button class="btn">Done</button></div>`,
  () => { sheet.close(); draw(); });
}
function personSheet(p) {
  openSheet(`<h2>${esc(p.name)}</h2><p>A new link replaces the old one, which stops working. ${esc(p.name)} would need to connect again.</p><p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn">Make a new link</button><button type="button" class="btn danger" data-act="person-remove" data-id="${esc(p.id)}">Remove ${esc(p.name)}</button>${cancel}</div>`,
  f => fromSheet(f.querySelector('.btn'), async () => { const { code } = await server('/people/renew', { id: p.id }); linkSheet(p.name, code); }));
}
async function copyLink(text) {
  const msg = sheet.querySelector('.msg');
  try { await navigator.clipboard.writeText(text); msg.className = 'msg'; msg.textContent = 'Copied'; }
  catch { const box = sheet.querySelector('[name=link]'); box.focus(); box.select(); msg.textContent = 'Press and hold the link to copy it.'; }
}

// Someone opened an invite link. On iPhone that opens Safari, which can't get alerts and doesn't share
// its data with the Home Screen app, so the link has to be carried over by hand.
function openInvite() {
  const text = location.href, invite = readInvite(text);
  if (!invite) return;
  if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone) {
    openSheet(`<h2>You’re invited to Hours</h2><p>Hours tracks where your time goes. To get alerts, set it up in this order:</p>
      <ol class="steps"><li>Copy your invite.</li><li>Tap Share in Safari, then Add to Home Screen.</li><li>Open Hours from its new icon.</li><li>Go to Setup, tap Connect alerts, and paste your invite.</li></ol>
      <label>Your invite<input name="link" readonly value="${esc(text)}"></label><p class="msg" role="status"></p>
      <div class="btns"><button type="button" class="btn main" data-act="invite-copy">Copy invite</button><button class="btn">Close</button></div>`,
    () => sheet.close());
  } else {
    history.replaceState(null, '', location.pathname);
    connectSheet(text);
  }
}

function connectSheet(link = '') {
  const own = alerts.url && !/^[\w-]{12}\.[\w-]{32}$/.test(alerts.passcode) && !link;
  openSheet(`<h2>Connect alerts</h2>
    <label>Invite link<input name="link" autocapitalize="off" autocorrect="off" autocomplete="off" placeholder="Paste your invite" value="${esc(link)}"></label>
    <p class="soft small">To send alerts, Hours shares your running category, its start time and limit, your review time and time zone, and your phone’s alert address with the server of the person who invited you. Your entries, totals, labels and notes stay on this phone.</p>
    <details class="others" ${own ? 'open' : ''}><summary>I run my own server</summary>
      <label>Server address<input name="url" type="url" inputmode="url" autocapitalize="off" autocorrect="off" placeholder="hours-alerts.you.workers.dev" value="${esc(own ? alerts.url : '')}"></label>
      <label>Passcode<input name="pass" type="password" autocomplete="off" value="${esc(own ? alerts.passcode : '')}"></label></details>
    <p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn main">Connect</button>${cancel}</div>`,
  f => {
    const msg = f.querySelector('.msg'), raw = f.url.value.trim();
    let next;
    if (f.link.value.trim()) {
      next = readInvite(f.link.value);
      if (!next) return msg.textContent = 'That isn’t a complete invite link. Copy the whole link and paste it again.';
    } else {
      if (!raw) return msg.textContent = 'Paste your invite link.';
      try { next = { url: new URL(/^https?:\/\//.test(raw) ? raw : 'https://' + raw).origin, passcode: f.pass.value }; } catch { return msg.textContent = 'Enter the address Cloudflare gave you, ending in workers.dev.'; }
      if (!next.passcode) return msg.textContent = 'Enter the passcode you chose for the server.';
    }
    return fromSheet(f.querySelector('.main'), async () => {
      const { key, owner } = await server('/key', null, next);
      if (key !== alerts.key || next.url !== alerts.url) alerts.on = false; // signed up somewhere else
      Object.assign(alerts, next, { key, owner: !!owner });
      saveAlerts(); alertsProblem = ''; people = null; sheet.close(); go('setup'); say('Connected');
      document.querySelector('[data-act="alerts-on"]')?.scrollIntoView({ block: 'center' });
    });
  });
}

async function turnOn() {
  // The permission prompt has to come straight from the tap, so nothing is awaited before it.
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    alertsProblem = 'Notifications are blocked. Allow them in iPhone Settings, under Notifications, then Hours.';
    return draw();
  }
  try {
    const { pushManager } = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(alerts.key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const old = await pushManager.getSubscription();
    if (old) await old.unsubscribe(); // it may belong to another server
    await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch { alertsProblem = 'Your phone couldn’t sign up for alerts. Check your connection and try again.'; return draw(); }
  alerts.on = true; alertsProblem = ''; saveAlerts();
  await syncAlerts(true);
  draw();
  if (!alertsProblem) say('Alerts are on');
}

async function turnOff() {
  alerts.on = false; alertsProblem = ''; saveAlerts(); draw();
  let told = true;
  try { await server('/off', {}); } catch { told = false; }
  // Unsubscribing on the phone is enough to stop alerts, even if the server can't be reached.
  try { await (await (await navigator.serviceWorker.ready).pushManager.getSubscription())?.unsubscribe(); } catch { /* already gone */ }
  say(told ? 'Alerts are off' : 'Alerts are off on this phone, but the server couldn’t be told');
}

async function testAlert() {
  try {
    const { status } = await server('/test', {});
    say(status === 201 || status === 200 ? 'Test sent. It should arrive in a few seconds' : status ? `Apple didn’t accept the alert (${status})` : 'Your server doesn’t know this phone. Turn alerts off and on again');
  } catch (e) { say(explain(e)); }
}

document.addEventListener('change', ev => {
  const field = ev.target.dataset.review;
  if (!field) return;
  if (field === 'on') alerts.review.on = ev.target.checked;
  if (field === 'day') alerts.review.day = Number(ev.target.value);
  if (field === 'time' && ev.target.value) alerts.review.time = ev.target.value;
  saveAlerts(); syncAlerts();
  if (field === 'on') draw();
});

// ---------- long timers ----------
// Works without the server too: it looks at the running timer whenever Hours is opened.
function longTimer(now) {
  const r = L.running(state), limit = r && L.cat(state, r.categoryId).alertHours;
  if (!limit) return null;
  const first = r.start + limit * L.HOUR, due = now >= first + AGAIN_AFTER ? first + AGAIN_AFTER : first;
  if (now < due) return null;
  let checked = {};
  try { checked = JSON.parse(localStorage.getItem(CHECKED_KEY)) || {}; } catch { /* ask */ }
  return checked.id === r.id && checked.at >= due ? null : r;
}
function checkTimer() { if (!sheet.open) { const r = longTimer(Date.now()); if (r) askAbout(r); } }

function askAbout(r) {
  const name = L.cat(state, r.categoryId).name;
  openSheet(`<h2>Is ${esc(name)} still going?</h2><p>It started ${L.dayStart(r.start) === L.dayStart(Date.now()) ? 'at' : date(r.start, { weekday: 'long' }) + ' at'} ${time(r.start)} and has run for ${dur(Date.now() - r.start)}.</p>
    <div class="btns stack"><button class="btn main">Still going</button><button type="button" class="btn" data-act="long-stop" data-id="${esc(r.id)}">Stop now</button><button type="button" class="btn" data-act="long-earlier" data-id="${esc(r.id)}">It ended earlier</button></div>`,
  () => { localStorage.setItem(CHECKED_KEY, JSON.stringify({ id: r.id, at: Date.now() })); sheet.close(); });
}
function endedEarlier(r) {
  const c = L.cat(state, r.categoryId), guess = Math.min(r.start + (c.alertHours || 1) * L.HOUR, Date.now());
  openSheet(`<h2>When did ${esc(c.name)} end?</h2><p>It started ${date(r.start, { weekday: 'long' })} at ${time(r.start)}.</p>
    <label>End<input type="datetime-local" name="end" value="${local(guess)}"></label><p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn main">Save end time</button>${cancel}</div>`,
  f => {
    const end = new Date(f.end.value).getTime(), msg = f.querySelector('.msg'), live = state.entries.find(e => e.id === r.id && e.end === null);
    if (!live) return sheet.close();
    if (!Number.isFinite(end)) return msg.textContent = 'Fill in both the date and the time.';
    if (end > Date.now()) return msg.textContent = 'Times can’t be in the future.';
    if (end - r.start < L.MIN) return msg.textContent = `It has to be after ${time(r.start)}, when it started.`;
    sheet.close();
    change(() => { live.end = end; return `${c.name} saved, ${dur(end - r.start)}`; });
  });
}

// ---------- weekly review ----------
function drawReview(now) {
  const from = L.weekStart(reviewAt), to = L.weekStart(reviewAt, 1), current = now < to, end = Math.min(now, to);
  // An unfinished week is compared with the same point in the week before.
  const lastFrom = L.weekStart(reviewAt, -1), lastTo = current ? L.dayStart(end, -7) + (end - L.dayStart(end)) : from;
  const sums = L.totals(state, from, to, now), last = L.totals(state, lastFrom, lastTo, now);
  const labels = L.labelTotals(state, from, to, now), lastLabels = L.labelTotals(state, lastFrom, lastTo, now);
  const total = o => Object.values(o).reduce((a, b) => a + b, 0), hasLast = total(last) > 0, blank = Math.max(0, end - from - total(sums));
  const diff = d => Math.abs(d) < L.MIN ? 'No change' : `${dur(Math.abs(d))} ${d > 0 ? 'more' : 'less'}`;
  const key = L.weekKey(from), lastNote = state.reviews[L.weekKey(lastFrom)];
  // Labels used in either week, so one that dropped to nothing still shows.
  const labelList = cid => {
    const m = labels[cid] || new Map(), was = lastLabels[cid] || new Map(), names = [...new Set([...m.keys(), ...was.keys()])];
    if (!names.some(l => l !== null)) return '';
    names.sort((a, b) => (a === null) - (b === null) || (m.get(b) || 0) - (m.get(a) || 0) || (was.get(b) || 0) - (was.get(a) || 0));
    return `<ul class="by-label">${names.map(l => `<li><span class="name">${l === null ? 'No label' : esc(l)}</span>${hasLast ? `<span class="num change">${diff((m.get(l) || 0) - (was.get(l) || 0))}</span>` : ''}<span class="num time">${dur(m.get(l) || 0)}</span></li>`).join('')}</ul>`;
  };
  const row = (name, color, t, d, goal, list = '') => `<li><div class="row"><strong><span class="dot" style="background:${color}"></span>${name}</strong><span class="num">${dur(t)}${goal ? ` of ${goal}h` : ''}</span></div>${hasLast ? `<div class="row soft small"><span></span><span class="num">${diff(d)}</span></div>` : ''}${list}</li>`;
  return `<div class="head"><div><h1>Weekly review</h1><span class="soft">${date(from, { day: 'numeric', month: 'short' })} to ${date(L.dayStart(from, 6), { day: 'numeric', month: 'short' })}</span></div><button class="link" data-tab="week">Done</button></div>
    ${lastNote ? `<p class="soft small">Your note from the week before</p><p class="last-note">${esc(lastNote)}</p>` : ''}
    <ul class="totals review">${state.categories.filter(c => !c.archived || sums[c.id]).map(c => row(esc(c.name), c.color, sums[c.id] || 0, (sums[c.id] || 0) - (last[c.id] || 0), c.goalHours, labelList(c.id))).join('')}
    ${row('Not logged', 'var(--track)', blank, blank - Math.max(0, lastTo - lastFrom - total(last)))}</ul>
    ${hasLast ? `<p class="soft small">Compared with ${current ? 'the same point in ' : ''}the week before.</p>` : ''}
    ${L.slices(state, from, to, now).some(x => x.entry.labels.length > 1) ? '<p class="soft small">An entry with two labels counts under both, so labels can add up to more than the category.</p>' : ''}
    <label class="review-note">What will you change next week?<textarea data-note="${key}" rows="4" maxlength="2000">${esc(state.reviews[key] || '')}</textarea></label><p class="soft small">Saved as you type.</p>`;
}
document.addEventListener('input', ev => {
  const key = ev.target.dataset.note;
  if (!key) return;
  if (ev.target.value.trim()) state.reviews[key] = ev.target.value; else delete state.reviews[key];
  save();
});

// ---------- opening from an alert ----------
function openFrom(alert, at) {
  if (sheet.open) sheet.close();
  if (alert === 'review') { reviewAt = at || Date.now(); go('review'); }
  if (alert === 'timer') {
    go('now');
    const r = L.running(state);
    if (r) askAbout(r); else say('That timer has already stopped');
  }
}
function startAlerts() {
  const q = new URLSearchParams(location.search);
  if (q.has('alert')) { history.replaceState(null, '', location.pathname); openFrom(q.get('alert'), Number(q.get('at'))); }
  if (location.hash.includes('invite=')) openInvite();
  checkTimer();
  syncAlerts(true);
  navigator.serviceWorker?.addEventListener('message', ev => openFrom(ev.data.alert, ev.data.at));
  window.addEventListener('online', () => syncAlerts(true));
}

const alertActs = {
  'alerts-connect': () => connectSheet(), 'alerts-on': turnOn, 'alerts-off': turnOff, 'alerts-test': testAlert,
  'long-stop': d => { sheet.close(); if (L.running(state)?.id === d.id) change(() => stopText(L.stop(state, Date.now()))); },
  'long-earlier': d => { const r = L.running(state); sheet.close(); if (r?.id === d.id) endedEarlier(r); },
  invite: inviteSheet,
  person: d => { const p = people?.find(x => x.id === d.id); if (p) personSheet(p); },
  'person-remove': (d, button) => fromSheet(button, async () => { await server('/people/remove', { id: d.id }); sheet.close(); people = people.filter(p => p.id !== d.id); draw(); say('Removed. Their alerts have stopped'); }),
  'invite-copy': () => copyLink(sheet.querySelector('[name=link]').value),
  'invite-share': () => navigator.share({ text: 'Here’s your invite to Hours, a time tracker. Open it in Safari on your iPhone:', url: sheet.querySelector('[name=link]').value }).catch(() => {}),
  review: () => { reviewAt = L.weekStart(Date.now(), weekOff); go('review'); },
};
