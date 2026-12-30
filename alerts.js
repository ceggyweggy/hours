// Alerts: keeps the server told about the running timer, asks about timers that ran long,
// and shows the weekly review. Loaded before app.js, which it relies on once things are running.
//
// Kept on this phone, outside backups because it holds the passcode:
// { url, passcode, key, on, review: { on, day, time } }
const ALERTS_KEY = 'hours.alerts', CHECKED_KEY = 'hours.checked', AGAIN_AFTER = 2 * Logic.HOUR;
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
let alerts = readAlerts(), alertsProblem = '', reviewAt = null;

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
  if (e.status === 401) return 'The passcode doesn’t match the one on your server.';
  if (e.status === 503) return 'Your server has no passcode yet. Set one with wrangler secret put PASSCODE.';
  if (e.status) return `Your server gave an error (${e.message}).`;
  return navigator.onLine ? 'Couldn’t reach your server. Check its address.' : 'You’re offline. Alerts will update when you’re back online.';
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
      const { key } = await server('/sync', { subscription, ...now });
      if (key !== alerts.key) { // the server was set up again, so this phone has to sign up again too
        await subscription.unsubscribe();
        alerts.on = false; alerts.key = key; saveAlerts(); alertsProblem = 'Your server was reset. Turn alerts on again.';
        break;
      }
      sentLast = text; alertsProblem = '';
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
    <div class="btns"><button class="btn" data-act="alerts-connect">Connect your server</button></div>`;
  if (!alerts.on) return `${head}<p>Your server is connected.</p>${problem}
    <div class="btns"><button class="btn main" data-act="alerts-on">Turn on alerts</button><button class="btn" data-act="alerts-connect">Change server</button></div>`;
  return `${head}<p>You’ll get an alert when a timer passes its category’s limit, and one more 2 hours later. Tap a category to change its limit.</p>${problem}
    <label class="switch"><input type="checkbox" data-review="on" ${alerts.review.on ? 'checked' : ''}><span>Weekly review alert</span></label>
    ${alerts.review.on ? `<div class="pair"><label>Day<select data-review="day">${DAYS.map((d, i) => `<option value="${i}" ${i === alerts.review.day ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
      <label>Time<input type="time" data-review="time" value="${esc(alerts.review.time)}"></label></div>` : ''}
    <div class="btns"><button class="btn" data-act="alerts-test">Send test alert</button><button class="btn danger" data-act="alerts-off">Turn off alerts</button></div>`;
}

function connectSheet() {
  openSheet(`<h2>Connect your server</h2>
    <label>Server address<input name="url" type="url" inputmode="url" autocapitalize="off" autocorrect="off" placeholder="hours-alerts.you.workers.dev" value="${esc(alerts.url)}"></label>
    <label>Passcode<input name="pass" type="password" autocomplete="off" value="${esc(alerts.passcode)}"></label>
    <p class="msg bad" role="alert"></p>
    <div class="btns"><button class="btn main">Connect</button>${cancel}</div>`,
  async f => {
    const msg = f.querySelector('.msg'), button = f.querySelector('.main');
    let url;
    try { const raw = f.url.value.trim(); url = new URL(/^https?:\/\//.test(raw) ? raw : 'https://' + raw).origin; } catch { return msg.textContent = 'Enter the address Cloudflare gave you, ending in workers.dev.'; }
    if (!f.pass.value) return msg.textContent = 'Enter the passcode you chose for the server.';
    const next = { url, passcode: f.pass.value };
    button.disabled = true; msg.textContent = '';
    try {
      const { key } = await server('/key', null, next);
      if (alerts.on && (key !== alerts.key || url !== alerts.url)) alerts.on = false;
      Object.assign(alerts, next, { key });
      saveAlerts(); alertsProblem = ''; sheet.close(); draw(); say('Server connected');
    } catch (e) { msg.textContent = explain(e); button.disabled = false; }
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
  const total = o => Object.values(o).reduce((a, b) => a + b, 0), hasLast = total(last) > 0, blank = Math.max(0, end - from - total(sums));
  const diff = d => Math.abs(d) < L.MIN ? 'No change' : `${dur(Math.abs(d))} ${d > 0 ? 'more' : 'less'}`;
  const key = L.weekKey(from), lastNote = state.reviews[L.weekKey(lastFrom)];
  const row = (name, color, t, d, goal) => `<li><div class="row"><strong><span class="dot" style="background:${color}"></span>${name}</strong><span class="num">${dur(t)}${goal ? ` of ${goal}h` : ''}</span></div>${hasLast ? `<div class="row soft small"><span></span><span class="num">${diff(d)}</span></div>` : ''}</li>`;
  return `<div class="head"><div><h1>Weekly review</h1><span class="soft">${date(from, { day: 'numeric', month: 'short' })} to ${date(L.dayStart(from, 6), { day: 'numeric', month: 'short' })}</span></div><button class="link" data-tab="week">Done</button></div>
    ${lastNote ? `<p class="soft small">Your note from the week before</p><p class="last-note">${esc(lastNote)}</p>` : ''}
    <ul class="totals review">${state.categories.filter(c => !c.archived || sums[c.id]).map(c => row(esc(c.name), c.color, sums[c.id] || 0, (sums[c.id] || 0) - (last[c.id] || 0), c.goalHours)).join('')}
    ${row('Not logged', 'var(--track)', blank, blank - Math.max(0, lastTo - lastFrom - total(last)))}</ul>
    ${hasLast ? `<p class="soft small">Compared with ${current ? 'the same point in ' : ''}the week before.</p>` : ''}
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
  checkTimer();
  syncAlerts(true);
  navigator.serviceWorker?.addEventListener('message', ev => openFrom(ev.data.alert, ev.data.at));
  window.addEventListener('online', () => syncAlerts(true));
}

const alertActs = {
  'alerts-connect': connectSheet, 'alerts-on': turnOn, 'alerts-off': turnOff, 'alerts-test': testAlert,
  'long-stop': d => { sheet.close(); if (L.running(state)?.id === d.id) change(() => stopText(L.stop(state, Date.now()))); },
  'long-earlier': d => { const r = L.running(state); sheet.close(); if (r?.id === d.id) endedEarlier(r); },
  review: () => { reviewAt = L.weekStart(Date.now(), weekOff); go('review'); },
};
