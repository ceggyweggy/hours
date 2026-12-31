# Tests

These open the real app in Chromium at iPhone size, and run the real alert server on your computer. They never touch your phone, your Cloudflare account or your entries. All the data in them is made up.

## Run them

You need Node 22. The first time only:

```bash
cd tests
npm install
npx playwright install chromium
```

Then:

```bash
npm test                  # everything, about 2 minutes
npm test labels alerts    # only these
```

Screenshots are saved in `tests/shots`, which isn't published.

## What's here

| File | Covers |
|---|---|
| `logging` | Timer, switching, editing, overlaps, backup and restore, offline |
| `categories` | Colours, archive, reordering, swiping, the Now screen staying still |
| `labels` | Adding, merging, choosing categories, data from earlier versions |
| `server` | When alerts are sent, encryption, refusals, weekly times across clock changes |
| `alerts` | Connecting, long timers, notifications, the weekly review |
| `sharing` | Invites, and keeping each person's alerts apart |
| `setup.mjs` | Shared helpers. Copy this and `run.mjs` to start tests for a new app |

## What they can't check

They use Chromium, not Safari, and a stand-in for Apple's push service. Try gestures on a real iPhone, and send yourself a real alert of each kind after changing anything in `server/`.
