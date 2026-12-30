// Data rules, with no screen code. All times are epoch milliseconds.
//
// state = {
//   version: 1,
//   categories: [{ id, name, color, goalHours, alertHours, archived }],
//   labels:     [{ name, categories: [id] }],   // no categories means it's for all of them
//   reviews:    { 'YYYY-MM-DD': note },        // weekly review notes, by the week's Monday
//   entries:    [{ id, categoryId, labels: [name], start, end, note, tz }]   // end === null: running
// }
// An entry has one category and any number of labels, stored by name.
// A label's categories decide where it's offered. They never change entries that already have it.
const Logic = (() => {
  const MIN = 60000, HOUR = 3600000;
  const COLORS = ['#F5B82E', '#EE7A8B', '#5CC2A5', '#4B59BE', '#7DB7EA', '#7A3B78', '#B5502F', '#5E7A35'];
  const NAVY = '#1A1F3D';
  const toRgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const toHex = rgb => '#' + rgb.map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
  function luminance(hex) {
    const [r, g, b] = toRgb(hex).map(v => { v /= 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
    return .2126 * r + .7152 * g + .0722 * b;
  }
  function contrast(a, b) { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + .05) / (lo + .05); }
  // Text colour that stays readable on any background: navy or white, or black for the few mid-tones where neither works.
  function textOn(hex) {
    const best = contrast(hex, NAVY) >= contrast(hex, '#FFFFFF') ? NAVY : '#FFFFFF';
    return contrast(hex, best) >= 4.5 ? best : '#000000';
  }
  // Hours before a timer counts as long. Categories saved before alerts existed get these too.
  const ALERT_HOURS = { classes: 3, work: 4, relaxing: 3, sleeping: 10 };
  const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const fresh = () => ({
    version: 1,
    categories: [
      ['classes', 'Classes', COLORS[0]], ['work', 'Work', COLORS[1]],
      ['relaxing', 'Relaxing', COLORS[2]], ['sleeping', 'Sleeping', COLORS[3]],
    ].map(([id, name, color]) => ({ id, name, color, goalHours: null, alertHours: ALERT_HOURS[id], archived: false })),
    labels: [],
    reviews: {},
    entries: [],
  });

  const running = s => s.entries.find(e => e.end === null) || null;
  const cat = (s, cid) => s.categories.find(c => c.id === cid);

  // The order of the list is the order on screen. Archived categories go after the active ones.
  function reorder(s, ids) {
    const moved = ids.map(i => cat(s, i)).filter(Boolean);
    s.categories = [...moved, ...s.categories.filter(c => !moved.includes(c))];
  }

  function newEntry(categoryId, start, end = null, note = '') {
    return { id: id(), categoryId, labels: [], start, end, note, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }

  // Ends the running entry. Anything under a minute is treated as a mis-tap and dropped.
  function stop(s, now) {
    const r = running(s);
    if (!r) return null;
    if (now - r.start < MIN) { s.entries = s.entries.filter(e => e !== r); return { entry: r, dropped: true }; }
    r.end = now;
    return { entry: r, dropped: false };
  }
  function start(s, categoryId, now) {
    const stopped = stop(s, now);
    s.entries.push(newEntry(categoryId, now));
    return stopped;
  }

  // Calendar arithmetic goes through Date so clock changes (23 and 25 hour days) work.
  function dayStart(t, offset = 0) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime(); }
  function weekStart(t, offset = 0) { const d = new Date(t); return dayStart(t, -((d.getDay() + 6) % 7) + offset * 7); }

  const weekKey = t => { const d = new Date(t); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };

  // Entries cut to a window, so sleep past midnight counts on both days.
  function slices(s, from, to, now) {
    return s.entries
      .map(e => ({ entry: e, from: Math.max(e.start, from), to: Math.min(e.end ?? now, to) }))
      .filter(x => x.to > x.from).sort((a, b) => a.from - b.from);
  }
  function totals(s, from, to, now) {
    const out = {};
    for (const x of slices(s, from, to, now)) {
      const c = x.entry.categoryId;
      out[c] = (out[c] || 0) + x.to - x.from;
    }
    return out;
  }

  // ---- labels ----
  const clean = v => String(v).replace(/\s+/g, ' ').trim().slice(0, 30);
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const label = (s, name) => s.labels.find(l => l.name === name);
  // Returns the label's stored spelling, adding it if it's new, so "cs 170" and "CS 170" stay one label.
  // categories only applies to a new label. An empty list means every category.
  function addLabel(s, v, categories = []) {
    const name = clean(v);
    if (!name) return null;
    const found = s.labels.find(l => same(l.name, name));
    if (!found) s.labels.push({ name, categories });
    return found ? found.name : name;
  }
  // Renaming to a label that already exists merges the two, including their categories.
  function renameLabel(s, from, v) {
    const name = clean(v), l = label(s, from), twin = s.labels.find(x => x !== l && same(x.name, name));
    if (twin) {
      twin.categories = l.categories.length && twin.categories.length ? [...new Set([...twin.categories, ...l.categories])] : [];
      s.labels = s.labels.filter(x => x !== l);
    } else l.name = name;
    const target = twin ? twin.name : name;
    for (const e of s.entries) e.labels = [...new Set(e.labels.map(x => x === from ? target : x))];
  }
  function deleteLabel(s, name) {
    s.labels = s.labels.filter(l => l.name !== name);
    for (const e of s.entries) e.labels = e.labels.filter(l => l !== name);
  }
  // Turns one category on or off for a label. No category id means "all categories".
  function toggleLabelCategory(s, name, categoryId) {
    const l = label(s, name);
    l.categories = !categoryId ? [] : l.categories.includes(categoryId) ? l.categories.filter(c => c !== categoryId) : [...l.categories, categoryId];
  }
  // Labels chosen for this category come first, then the ones used with it most. One entry can be
  // left out so the order doesn't jump around while that entry is being labelled.
  function rankLabels(s, categoryId, exceptId) {
    const here = {}, all = {};
    for (const e of s.entries) if (e.id !== exceptId) for (const l of e.labels) {
      all[l] = (all[l] || 0) + 1;
      if (e.categoryId === categoryId) here[l] = (here[l] || 0) + 1;
    }
    return s.labels.map((l, i) => ({
      name: l.name, i, here: here[l.name] || 0, all: all[l.name] || 0,
      chosen: l.categories.includes(categoryId), any: !l.categories.length,
    })).sort((a, b) => b.chosen - a.chosen || b.here - a.here || a.i - b.i);
  }
  // Time per label within each category. An entry with two labels counts in full under both.
  function labelTotals(s, from, to, now) {
    const out = {};
    for (const x of slices(s, from, to, now)) {
      const m = out[x.entry.categoryId] ??= new Map();
      for (const l of x.entry.labels.length ? x.entry.labels : [null]) m.set(l, (m.get(l) || 0) + x.to - x.from);
    }
    return out;
  }

  // Overlaps under a minute come from hidden seconds, so they are not worth asking about.
  const overlaps = (s, e, now) => s.entries.filter(o => o.id !== e.id &&
    Math.min(o.end ?? now, e.end ?? now) - Math.max(o.start, e.start) >= MIN);

  // Saves an entry and trims whatever it overlaps: only one thing happens at a time.
  function put(s, e, now) {
    const eEnd = e.end ?? now, kept = [];
    for (const o of s.entries) {
      if (o.id === e.id) continue;
      const oEnd = o.end ?? now;
      if (oEnd <= e.start || o.start >= eEnd) { kept.push(o); continue; }
      const before = e.start - o.start, after = oEnd - eEnd;
      if (before >= MIN) kept.push({ ...o, end: e.start });
      if (after >= MIN || (o.end === null && e.end !== null)) kept.push({ ...o, id: before >= MIN ? id() : o.id, start: eEnd });
    }
    kept.push(e);
    s.entries = kept.sort((a, b) => a.start - b.start);
  }

  // Checks a backup file. Throws a message the person can act on.
  function parse(text) {
    let d;
    try { d = JSON.parse(text); } catch { throw new Error('That file isn’t an Hours backup. Choose a file named hours-backup.'); }
    if (!d || d.version !== 1 || !Array.isArray(d.categories) || !Array.isArray(d.entries) || !d.categories.length)
      throw new Error('That file isn’t an Hours backup. Choose a file named hours-backup.');
    const categories = d.categories.filter(c => c && typeof c.id === 'string' && typeof c.name === 'string').map(c => ({
      id: c.id, name: c.name, color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toUpperCase() : COLORS[4],
      goalHours: c.goalHours > 0 ? Number(c.goalHours) : null, alertHours: c.alertHours === undefined ? ALERT_HOURS[c.id] || 3 : c.alertHours > 0 ? Number(c.alertHours) : null, archived: !!(c.archived ?? c.hidden), // called hidden in the first versions
    }));
    const ids = new Set(categories.map(c => c.id));
    // Backups from before labels existed have none, which is fine.
    const names = v => Array.isArray(v) ? v.filter(l => typeof l === 'string') : [];
    const labelled = { labels: [] };
    // The first version with labels stored plain names.
    for (const l of Array.isArray(d.labels) ? d.labels : []) {
      if (typeof l === 'string') addLabel(labelled, l);
      else if (l && typeof l.name === 'string') addLabel(labelled, l.name, [...new Set(names(l.categories).filter(c => ids.has(c)))]);
    }
    const reviews = Object.fromEntries(Object.entries(d.reviews || {}).filter(([k, v]) => /^\d{4}-\d\d-\d\d$/.test(k) && typeof v === 'string' && v));
    let live = false;
    const entries = d.entries.filter(e => {
      if (!e || !ids.has(e.categoryId) || !Number.isFinite(e.start)) return false;
      if (e.end === null) { if (live) return false; return live = true; }
      return Number.isFinite(e.end) && e.end > e.start;
    }).map(e => ({ id: String(e.id), categoryId: e.categoryId, labels: [...new Set(names(e.labels).map(l => addLabel(labelled, l)).filter(Boolean))], start: e.start, end: e.end, note: String(e.note || ''), tz: String(e.tz || '') }));
    if (!categories.length) throw new Error('That backup has no categories in it.');
    return { version: 1, categories, labels: labelled.labels, reviews, entries };
  }

  function csv(s) {
    // A leading = + - @ would run as a formula in a spreadsheet.
    const q = v => '"' + String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"';
    const rows = s.entries.filter(e => e.end !== null).map(e => {
      return [cat(s, e.categoryId).name, e.labels.join('; '), new Date(e.start).toISOString(), new Date(e.end).toISOString(), Math.round((e.end - e.start) / MIN), e.tz, e.note].map(q).join(',');
    });
    return ['category,labels,start_utc,end_utc,minutes,time_zone,note', ...rows].join('\n');
  }

  return { MIN, HOUR, COLORS, toRgb, toHex, contrast, textOn, id, fresh, running, cat, reorder, newEntry, start, stop, dayStart, weekStart, weekKey, slices, totals, addLabel, renameLabel, deleteLabel, toggleLabelCategory, rankLabels, labelTotals, overlaps, put, parse, csv };
})();
if (typeof module !== 'undefined') module.exports = Logic;
