# Hours

A personal time tracker for iPhone. Tap a category to start it; tapping another one switches over. No account and no server: entries are stored only on the phone.

## Put it on your phone

1. Create a public GitHub repository called `hours`.
2. On the repository page choose **Add file**, then **Upload files**. Drag in everything in this folder and commit.
3. Go to **Settings**, then **Pages**. Set the source to **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two, open `https://YOUR-USERNAME.github.io/hours/` in Safari on your iPhone.
5. Tap **Share**, then **Add to Home Screen**. Open Hours from the new icon before you log anything, because Safari and the Home Screen app keep separate data.

## Update it

Commit your changes, wait for Pages to publish, then close and reopen the app. Your entries are not affected.

Don't delete the Home Screen icon to force an update: that deletes your entries. Save a backup first if you ever need to reinstall.

## Files

| File | What it does |
|---|---|
| `logic.js` | Data format and rules: switching, trimming overlaps, totals, backups |
| `app.js` | Screens, forms and taps |
| `style.css` | Colours and layout |
| `sw.js` | Makes the app work offline |

## Data format

- **Category:** `{ id, name, color, goalHours, archived }`. Archived categories keep their entries but can't be used for new ones.
- **Label:** `{ name, categories }`. The categories decide where a label is offered; an empty list means all of them. An entry can have several labels.
- **Entry:** `{ id, categoryId, labels, start, end, note, tz }`. Times are epoch milliseconds. `end` is `null` while the entry is running.

## Things to know

- Entries are displayed in the phone's current time zone, so older entries shift on screen when you travel. Durations stay correct, and the time zone of each entry is stored.
- Entries under a minute are treated as mis-taps and not saved.
- Weeks start on Monday.
