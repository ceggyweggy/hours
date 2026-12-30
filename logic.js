// Data rules, with no screen code. All times are epoch milliseconds.
//
// state = {
//   version: 1,
//   categories: [{ id, name, color, parentId, goalHours, hidden }],
//   entries:    [{ id, categoryId, start, end, note, tz }]   // end === null: running
// }
// parentId is null for a top-level category. A subcategory points to its parent,
// and its time counts towards the parent in every total.
const Logic = (() => {
  const MIN = 60000, HOUR = 3600000;
  const COLORS = ['#F5B82E', '#EE7A8B', '#5CC2A5', '#4B59BE', '#7DB7EA', '#7A3B78', '#B5502F', '#5E7A35'];
  const LIGHT_TEXT = ['#4B59BE', '#7A3B78', '#B5502F', '#5E7A35'];
  const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const fresh = () => ({
    version: 1,
    categories: [
      ['classes', 'Classes', COLORS[0]], ['work', 'Work', COLORS[1]],
      ['relaxing', 'Relaxing', COLORS[2]], ['sleeping', 'Sleeping', COLORS[3]],
    ].map(([id, name, color]) => ({ id, name, color, parentId: null, goalHours: null, hidden: false })),
    entries: [],
  });

  const running = s => s.entries.find(e => e.end === null) || null;
  const cat = (s, cid) => s.categories.find(c => c.id === cid);
  function root(s, cid) {
    let c = cat(s, cid);
    for (let i = 0; c && c.parentId && i < 10; i++) c = cat(s, c.parentId) || { ...c, parentId: null };
    return c;
  }

  function newEntry(categoryId, start, end = null, note = '') {
    return { id: id(), categoryId, start, end, note, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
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

  // Entries cut to a window, so sleep past midnight counts on both days.
  function slices(s, from, to, now) {
    return s.entries
      .map(e => ({ entry: e, from: Math.max(e.start, from), to: Math.min(e.end ?? now, to) }))
      .filter(x => x.to > x.from).sort((a, b) => a.from - b.from);
  }
  function totals(s, from, to, now) {
    const out = {};
    for (const x of slices(s, from, to, now)) {
      const r = root(s, x.entry.categoryId);
      if (r) out[r.id] = (out[r.id] || 0) + x.to - x.from;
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
      id: c.id, name: c.name, color: COLORS.includes(c.color) ? c.color : COLORS[4],
      parentId: typeof c.parentId === 'string' ? c.parentId : null,
      goalHours: c.goalHours > 0 ? Number(c.goalHours) : null, hidden: !!c.hidden,
    }));
    const ids = new Set(categories.map(c => c.id));
    let live = false;
    const entries = d.entries.filter(e => {
      if (!e || !ids.has(e.categoryId) || !Number.isFinite(e.start)) return false;
      if (e.end === null) { if (live) return false; return live = true; }
      return Number.isFinite(e.end) && e.end > e.start;
    }).map(e => ({ id: String(e.id), categoryId: e.categoryId, start: e.start, end: e.end, note: String(e.note || ''), tz: String(e.tz || '') }));
    if (!categories.length) throw new Error('That backup has no categories in it.');
    return { version: 1, categories, entries };
  }

  function csv(s) {
    // A leading = + - @ would run as a formula in a spreadsheet.
    const q = v => '"' + String(v).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""') + '"';
    const rows = s.entries.filter(e => e.end !== null).map(e => {
      const c = cat(s, e.categoryId), r = root(s, e.categoryId);
      return [r.name, c === r ? '' : c.name, new Date(e.start).toISOString(), new Date(e.end).toISOString(), Math.round((e.end - e.start) / MIN), e.tz, e.note].map(q).join(',');
    });
    return ['category,subcategory,start_utc,end_utc,minutes,time_zone,note', ...rows].join('\n');
  }

  return { MIN, HOUR, COLORS, LIGHT_TEXT, id, fresh, running, cat, root, newEntry, start, stop, dayStart, weekStart, slices, totals, overlaps, put, parse, csv };
})();
if (typeof module !== 'undefined') module.exports = Logic;
