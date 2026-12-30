// Works out when alerts are due. All times are epoch milliseconds.
const MIN = 60000, HOUR = 60 * MIN;
export const AGAIN_AFTER = 2 * HOUR; // the second and last alert for a timer

// timer.sent counts alerts already sent: 0, 1 or 2.
export function timerDue(t) {
  if (!t || t.sent > 1) return null;
  return t.start + t.limitMinutes * MIN + (t.sent ? AGAIN_AFTER : 0);
}

// Alerts that were due before the server heard about the timer are skipped: the app was open to tell
// it, and the app asks about long timers itself.
export function skipPast(t, now) {
  let sent = 0;
  while (sent < 2 && timerDue({ ...t, sent }) <= now) sent++;
  return { ...t, sent };
}

function parts(t, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(t).map(x => [x.type, Number(x.value)]));
  return [p.year, p.month - 1, p.day, p.hour, p.minute];
}
function localToUtc(wanted, tz) {
  const target = Date.UTC(...wanted);
  let t = target;
  for (let i = 0; i < 3; i++) t += target - Date.UTC(...parts(t, tz));
  return t;
}
// The next time it's this weekday (0 = Sunday) and clock time in the given time zone.
export function nextWeekly(after, { day, hour, minute, tz }) {
  const [y, m, d] = parts(after, tz);
  for (let i = 0; i < 9; i++) {
    if (new Date(Date.UTC(y, m, d + i)).getUTCDay() !== day) continue;
    const t = localToUtc([y, m, d + i, hour, minute], tz);
    if (t > after) return t;
  }
  return after + 7 * 24 * HOUR;
}
