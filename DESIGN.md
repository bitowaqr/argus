# Argus — Design Document

A macOS background app that automatically tracks how you spend your time by monitoring active windows and classifying activities using AI. Built for one user (Paul), optimized for near-zero cost.

---

## How It Works — The Core Loop

```
Every 60 seconds:
  1. Query macOS: "What app/window/URL is active right now?"
     ├─ NO  → continue current activity block, done
     └─ YES → is this a known app/domain in the classification cache?
              ├─ YES → start new activity block with cached classification
              └─ NO  → take screenshot, queue for next API batch
  3. Check: any keyboard/mouse input in the last 5 minutes?
     └─ NO  → mark as AFK

Every 5-10 minutes:
  4. Any queued unknowns? → batch them into ONE Gemini API call
     ├─ SUCCESS → store classifications in cache, update activity log
     └─ FAILURE → log as UNKNOWN (user can classify manually later)
```

---

## 1. Window Monitoring (Free, No API)

Every 60 seconds, we collect three signals using `osascript`:

| Signal | Source | Example |
|---|---|---|
| **Active app name** | System Events | `Google Chrome`, `Terminal`, `VS Code` |
| **Window title** | System Events | `(5) Feed \| LinkedIn - Google Chrome` |
| **Browser URL** | App-specific AppleScript | `https://www.linkedin.com/feed/` |

Additionally, we check **idle time** (seconds since last keyboard/mouse input) via macOS `IOKit` / `HIDIdleTime`.

### What Triggers a "Change"

A change is detected when the **app name** or **URL (sub)domain** (subdomain + domain) differs from the previous poll.

**Confirmation rule:** a new activity must persist for **2 consecutive polls** (i.e., ~1 minute) before it's confirmed and logged. If it reverts within that window, it's treated as a blip and ignored. This prevents rapid alt-tabbing from creating noise.

### Idle / AFK Detection

If `HIDIdleTime > 5 minutes` with no window change → current activity block ends, new block starts as `AFK`. When input resumes, AFK block ends and normal tracking resumes.

### OFF Detection

When the app launches, it checks the timestamp of the last logged activity. Any gap between that timestamp and now is retrospectively filled as `OFF`.

---

## 2. Classification Cache (Persistent, User-Editable)

A JSON file that maps known app/domain combos to activity classifications. This is the brain of the cost optimization — once something is classified, it never needs the API again.

### Cache Key Rules

| App Type | Cache Key | Example |
|---|---|---|
| Non-browser apps | `app_name` | `Terminal` |
| Browser (any) | `app_name \| subdomain.domain` | `Google Chrome \| linkedin.com` |
| Browser (no subdomain) | `app_name \| domain` | `Google Chrome \| youtube.com` |

Path is never included. `linkedin.com/feed` and `linkedin.com/messaging` share the same key.

### Cache File Format

Location: `~/.argus/classifications.json`

```json
{
  "Terminal": {
    "activity": "Work",
    "subcategory": "Coding",
    "classified_by": "manual",
    "date_added": "2025-02-06"
  },
  "Google Chrome | linkedin.com": {
    "activity": "Work",
    "subcategory": "Networking",
    "classified_by": "gemini",
    "date_added": "2025-02-06"
  },
  "Google Chrome | youtube.com": {
    "activity": "Leisure",
    "subcategory": "Video",
    "classified_by": "gemini",
    "date_added": "2025-02-06"
  },
  "Spotify": {
    "activity": "Leisure",
    "subcategory": "Music",
    "classified_by": "manual",
    "date_added": "2025-02-06"
  }
}
```

- `classified_by`: `"gemini"` or `"manual"` — manual always wins, never overwritten by AI
- Entries are **permanent** (no TTL/expiry)
- User can edit this file directly to correct misclassifications

---

## 3. Gemini API Classification (Rare, Batched)

Only called when the cache has a MISS — i.e., a new app or domain appears that hasn't been seen before.

### When It Fires

Unknown entries are **queued** and sent in a single batched API call every 5-10 minutes. The batch contains an array of screenshots + metadata, all classified in one request.

### Model & Settings

| Setting | Value | Rationale |
|---|---|---|
| **Model** | `gemini-3-flash-preview` | Best quality flash model available |
| **Resolution** | `MEDIA_RESOLUTION_LOW` (260 tokens/image) | Sufficient for app/website identification; tested and verified |
| **Fallback model** | `gemini-2.5-flash-lite` | If primary fails or for cost reduction |

### What Gets Sent

For each unknown entry in the batch:
1. **Text metadata** (free tokens, high signal):
   - Active app name
   - Window title
   - URL domain
2. **Screenshot** of the full screen at time of detection

### Prompt Strategy

Structured JSON output requested. Clear category definitions. Metadata sent as text alongside image so the model has reliable context before even looking at the screenshot.

### Failure Handling

- API timeout/error → log activity as `UNKNOWN`
- Classification doesn't match expected schema → log as `UNKNOWN`
- `UNKNOWN` entries are visible in the dashboard for manual classification later
- Rate limiting: never more than 1 API call per 5 minutes

### Cost Estimate

Since API is only called on cache misses:

| Period | Expected New Combos | API Calls | Cost (Flash 3, LOW res) |
|---|---|---|---|
| Day 1 | ~30-50 | ~5-10 batches | ~$0.01-0.03 |
| Day 2-7 | ~5-15/day | ~1-3 batches | ~$0.003-0.01 |
| Week 2+ | ~2-5/day | ~1 batch | ~$0.001-0.003 |
| **Monthly steady-state** | | | **< $0.50** |

A daily spend cap will be implemented as a failsafe (default: $1.00/day).

---

## 4. Activity Categories

| Category | Examples | Color (dashboard) |
|---|---|---|
| **Work** | Coding, emails, spreadsheets, research, documentation | Blue |
| **Leisure** | Twitter, YouTube, Reddit, games, casual browsing | Orange |
| **AFK** | No keyboard/mouse input for >5 minutes | Gray |
| **OFF** | App not running (filled retrospectively) | Dark gray |
| **UNKNOWN** | API failed or classification uncertain | Yellow |
| **Other** | Anything that doesn't fit above; AI can suggest | Purple |

Each category has a free-form `subcategory` field (e.g., Work/Coding, Work/Email, Leisure/YouTube, Leisure/Social Media).

---

## 5. Activity Log

### Format

Location: `~/.argus/data/activities.json`

```json
[
  {
    "start": "2025-02-06T09:00:00",
    "end": "2025-02-06T10:32:00",
    "duration_minutes": 92,
    "activity": "Work",
    "subcategory": "Coding",
    "app": "Terminal",
    "domain": null,
    "window_title": "~/projects/argus"
  },
  {
    "start": "2025-02-06T10:32:00",
    "end": "2025-02-06T10:45:00",
    "duration_minutes": 13,
    "activity": "Leisure",
    "subcategory": "Video",
    "app": "Google Chrome",
    "domain": "youtube.com",
    "window_title": "Why Nematodes Matter - YouTube"
  },
  {
    "start": "2025-02-06T10:45:00",
    "end": "2025-02-06T11:02:00",
    "duration_minutes": 17,
    "activity": "AFK",
    "subcategory": null,
    "app": null,
    "domain": null,
    "window_title": null
  }
]
```

### Block Merging

Activities are stored as **blocks**, not individual poll entries. A block has a start time and an open-ended end time that extends with each consecutive poll of the same activity. When the activity changes (confirmed after 1-minute debounce), the current block is closed and a new one begins.

This means 2.5 hours of coding = 1 entry, not 150 entries.

### OFF Backfill

On app launch, the system checks the last logged entry's `end` timestamp. Everything between that and the current time is inserted as a single `OFF` block.

---

## 6. Dashboard

A local web application served by Flask, visualized with D3.js.

### Core Visualizations

1. **Timeline Strip** (hero view)
   - X-axis: hours 0-24
   - Colored horizontal bars showing activity type
   - Y-axis: stack multiple days (scrollable)
   - Click any block to see details (app, domain, window title, duration)

2. **Daily Breakdown**
   - Pie/donut chart of time per category
   - Bar chart of time per subcategory

3. **Trends & Aggregates**
   - Average work hours per day (last 7 days, 30 days, 90 days, all time)
   - Leisure vs Work ratio over time
   - Most used apps/domains ranked
   - Longest work streak, longest leisure streak
   - Day-of-week patterns
   - Heatmap: hours × days with color intensity

4. **Detail View**
   - Filterable table of all activity blocks
   - Search by app, domain, category
   - Edit UNKNOWN entries directly from dashboard

### Serving

- Runs on `localhost:5050` (or configurable port)
- Launched from the menu bar app (click "Open Dashboard")
- Reads directly from the activity JSON file

---

## 7. Nudge Agent

A context-aware notification system that gently redirects during leisure time.

### When It Fires

- Checks activity log every 5 minutes
- Only sends notifications when current activity is `Leisure` (or `Other`)
- Never interrupts `Work` or `AFK`
- Maximum 1 notification per 30 minutes (no nagging)

### Context Window

- Has access to the last 6 hours of activity history
- Context resets after 6 hours of `AFK` or `OFF` (fresh start)
- Understands time of day (lunch breaks, end of day)

### Persona Rules

1. **Never scolds. Reflects.** Not "Stop watching YouTube" but "You know you'll regret this."
2. **Silence is its most powerful tool.** Deep work = no interruptions. No cheerleading. The absence of a message IS the message.
3. **Assumes good intent.** Offers gentle redirects, not guilt trips. "You could just start with 15 minutes of emails."
4. **Speaks in "you" and "we", never "I".** It's an extension of your awareness, not a separate entity.
5. **Practical, not philosophical.** "Finish this clip and get back to work." Specific. Actionable.
6. **Knows your patterns.** Uses activity history to make well-timed suggestions.

### Example Messages

| Moment | Message |
|---|---|
| 8:45 AM, opens Twitter first thing | "You could start with 15 minutes of emails first — Twitter will still be there." |
| 9:00 AM, starts coding | *(silence)* |
| 10:30 AM, still coding | *(silence — flow is sacred)* |
| 11:15 AM, opens YouTube | *(silence — first time, could be a break)* |
| 11:35 AM, still on YouTube | "Finish this one and come back?" |
| 11:40 AM, returns to work | "Good decision." |
| 13:00, lunch break browsing | *(silence — context-aware, knows it's lunch)* |
| 14:15, Reddit | "If I'm on right now, it's probably because you wanted to stay focused this afternoon." |
| 14:17, closes Reddit | *(silence — don't reward the obvious)* |
| 16:00, 2 hours deep into analysis | *(silence)* |
| 17:30, end of day | "Strong afternoon. See you tomorrow." |

### Delivery

macOS native notifications via `osascript`, top-right, with sound.

---

## 8. Tech Stack

| Component | Technology | Why |
|---|---|---|
| **Menu bar app** | Python + `rumps` | Lightweight, native macOS menu bar integration |
| **Window monitoring** | `osascript` (AppleScript) | Direct access to active app, window title, browser URL |
| **Idle detection** | `IOKit` / `HIDIdleTime` | macOS native, no polling overhead |
| **Screenshots** | `screencapture` (macOS built-in) | Reliable, supports all screens |
| **AI classification** | Gemini API (`gemini-3-flash-preview`) | Best price/quality for vision tasks |
| **Dashboard server** | Flask | Simple, serves local web UI |
| **Dashboard visuals** | D3.js | Powerful, flexible, beautiful charts |
| **Data storage** | JSON files | Simple, human-readable, user-editable |
| **Notifications** | `osascript` | Native macOS notifications with sound |

---

## 9. File Structure

```
argus/
├── argus/
│   ├── app.py              # Menu bar app, main entry point, orchestrator
│   ├── monitor.py          # Window polling: app name, title, URL, idle time
│   ├── classifier.py       # Gemini API calls, batching, prompt construction
│   ├── cache.py            # Classification cache (read/write/lookup)
│   ├── logger.py           # Activity log: block creation, merging, OFF backfill
│   ├── nudge.py            # Notification agent: context, persona, delivery
│   ├── capture.py          # Screenshot capture + cleanup
│   └── config.py           # All settings: intervals, API key, paths, thresholds
├── dashboard/
│   ├── server.py           # Flask app
│   ├── static/
│   │   ├── d3.min.js
│   │   ├── dashboard.js    # D3 visualizations
│   │   └── styles.css
│   └── templates/
│       └── index.html
├── data/                   # Default data directory (configurable)
│   ├── activities.json     # Activity log
│   └── classifications.json # Classification cache
├── tools/
│   └── gemini.sh           # CLI test utility for Gemini API
├── requirements.txt
├── DESIGN.md               # This document
└── README.md               # Original project brief
```

Default data location: `~/.argus/` (so it persists independently of the code directory).

---

## 10. Configuration Defaults

```python
POLL_INTERVAL = 60              # seconds between active window checks
CHANGE_CONFIRM_POLLS = 2       # consecutive polls needed to confirm activity change
AFK_THRESHOLD = 300             # seconds of no input before marking AFK
API_BATCH_INTERVAL = 300        # seconds between Gemini API batch calls (5 min)
API_DAILY_COST_CAP = 1.00      # USD, pause API calls if exceeded
NUDGE_COOLDOWN = 1800           # seconds between nudge notifications (30 min)
NUDGE_CONTEXT_WINDOW = 21600   # seconds of history for nudge context (6 hours)
GEMINI_MODEL = "gemini-3-flash-preview"
GEMINI_RESOLUTION = "MEDIA_RESOLUTION_LOW"
DASHBOARD_PORT = 5050
DATA_DIR = "~/.argus/"
```

---

## 11. Permissions Required

| Permission | Why | How to Grant |
|---|---|---|
| **Screen Recording** | `screencapture` needs this for screenshots | System Settings → Privacy → Screen Recording |
| **Accessibility** | Reading window titles via System Events | System Settings → Privacy → Accessibility |
| **Notifications** | Nudge agent sends macOS notifications | Auto-prompted on first notification |

---

## 12. Key Design Decisions (Documented)

| Decision | Choice | Reasoning |
|---|---|---|
| Poll frequency | 60 seconds | Fast enough to catch changes, low overhead |
| API call frequency | Max 1 per 5 minutes, batched | Cost control; batch multiple unknowns in one call |
| Change confirmation | 2 consecutive polls (~1 min) | Prevents noise from rapid app switching |
| Cache key granularity | App name (non-browser) or app + subdomain.domain (browser) | Path-level is too granular, domain-level captures intent |
| Cache persistence | Permanent, user-editable | No surprise reclassifications; user is in control |
| AFK threshold | 5 minutes no input | Standard idle threshold; configurable |
| Image resolution | MEDIA_RESOLUTION_LOW (260 tokens) | Tested: same classification quality as HIGH at 4x fewer tokens |
| Model | gemini-3-flash-preview | Best vision quality in flash tier; tested and verified |
| OFF backfill | Insert on app launch | Simple; gaps in the log = app was off |
| Failed classification | Log as UNKNOWN | Never lose data; user can fix later |
| Dashboard | Local Flask + D3.js | No external dependencies; full control over visualization |
