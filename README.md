# Hours

A personal time tracker for iPhone. Tap a category to start it; tapping another one switches over. Entries are stored only on the phone. Alerts are optional and use a small server of your own.

## Put it on your phone

1. Create a public GitHub repository called `hours`.
2. On the repository page choose **Add file**, then **Upload files**. Drag in everything in this folder and commit.
3. Go to **Settings**, then **Pages**. Set the source to **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two, open `https://YOUR-USERNAME.github.io/hours/` in Safari on your iPhone.
5. Tap **Share**, then **Add to Home Screen**. Open Hours from the new icon before you log anything, because Safari and the Home Screen app keep separate data.

## Set up alerts

You need a free Cloudflare account, Node.js, and an iPhone on iOS 16.4 or later.

```bash
cd server
npx wrangler login
npx wrangler deploy
npx wrangler secret put PASSCODE
```

`deploy` prints the server's address, ending in `workers.dev`. `secret put` asks you to choose a passcode: make it long, and don't save it in this folder. Then open Hours from its icon, go to **Setup**, then **Alerts**, and tap **Connect alerts**, then **I run my own server**.

### Share alerts

In **Setup**, under **Sharing**, tap **Invite someone** and send them the link. Each person's alerts are kept apart, and you can replace a link or remove someone at any time. Never give anyone your passcode: it would connect them as you.

### What the server stores

For each person, the server stores the running timer's category name, start time and limit, your review time and time zone, and the address Apple uses to reach your phone. Entries, totals, labels and notes stay on the phone. If your site moves, change `APP_ORIGIN` and `APP_URL` in `server/wrangler.jsonc` and deploy again.

## Update it

Commit your changes, wait for Pages to publish, then close and reopen the app. Your entries are not affected.

Don't delete the Home Screen icon to force an update: that deletes your entries. Save a backup first if you ever need to reinstall.

## Files

| File | What it does |
|---|---|
| `logic.js` | Data format and rules: switching, trimming overlaps, totals, backups |
| `app.js` | Screens, forms and taps |
| `alerts.js` | Alert settings, the long-timer question and the weekly review |
| `style.css` | Colours and layout |
| `sw.js` | Makes the app work offline and shows alerts |
| `tests/` | Checks to run before publishing a change. See `tests/README.md` |
| `server/` | The Cloudflare Worker that sends alerts |

## Data format

- **Category:** `{ id, name, color, goalHours, alertHours, archived }`. Archived categories keep their entries but can't be used for new ones.
- **Label:** `{ name, categories }`. The categories decide where a label is offered; an empty list means all of them. An entry can have several labels.
- **Review note:** `reviews` maps the Monday of a week to its note.
- **Entry:** `{ id, categoryId, labels, start, end, note, tz }`. Times are epoch milliseconds. `end` is `null` while the entry is running.

## Things to know

- Entries are displayed in the phone's current time zone, so older entries shift on screen when you travel. Durations stay correct, and the time zone of each entry is stored.
- Entries under a minute are treated as mis-taps and not saved.
- Weeks start on Monday.
