"""Activity log — stores activity blocks in ~/.argus/activities.json."""

import json
import threading
from datetime import datetime, date
from pathlib import Path

from . import config


class ActivityLogger:
    """Manages the activity log.

    Activities are stored as blocks with start/end times.
    Consecutive same-activity polls extend the current block.
    When activity changes, current block is closed and new one opens.

    Block format:
    {
        "start": "2025-02-06T09:00:00",
        "end": "2025-02-06T10:32:00",
        "duration_minutes": 92,
        "activity": "Work",
        "subcategory": "Coding",
        "app": "Terminal",
        "domain": null,
        "window_title": "~/projects/argus"
    }
    """

    def __init__(self):
        """Load activities from disk."""
        config.ensure_dirs()
        self._path = Path(config.ACTIVITIES_FILE)
        self._lock = threading.Lock()
        self._activities = self._load()

    def get_current_block(self) -> dict | None:
        """Return the last (current/open) activity block, or None."""
        with self._lock:
            return self._activities[-1] if self._activities else None

    def start_block(self, activity: str, subcategory: str | None, app: str | None,
                    domain: str | None, window_title: str | None):
        """Close current block (if any) and start a new one."""
        now = _now_iso()
        with self._lock:
            if self._activities:
                self._close_last(now)
            self._activities.append({
                "start": now,
                "end": now,
                "duration_minutes": 0,
                "activity": activity,
                "subcategory": subcategory,
                "app": app,
                "domain": domain,
                "window_title": window_title,
            })
            self._save()

    def extend_current_block(self):
        """Extend the current block's end time to now. Called when same activity continues."""
        now = _now_iso()
        with self._lock:
            if not self._activities:
                return
            block = self._activities[-1]
            block["end"] = now
            block["duration_minutes"] = _duration_minutes(block["start"], now)
            self._save()

    def close_current_block(self):
        """Close the current block by setting end time to now and computing duration."""
        now = _now_iso()
        with self._lock:
            if not self._activities:
                return
            self._close_last(now)
            self._save()

    def backfill_off(self):
        """On app launch: insert an OFF block covering the gap between last end and now.
        If no previous blocks exist, do nothing."""
        now = _now_iso()
        with self._lock:
            if not self._activities:
                return
            last_end = self._activities[-1]["end"]
            if last_end == now:
                return
            self._activities.append({
                "start": last_end,
                "end": now,
                "duration_minutes": _duration_minutes(last_end, now),
                "activity": "OFF",
                "subcategory": None,
                "app": None,
                "domain": None,
                "window_title": None,
            })
            self._save()

    def get_activities(self, since: str | None = None) -> list[dict]:
        """Return activities, optionally filtered to those after 'since' ISO timestamp."""
        with self._lock:
            if since is None:
                return list(self._activities)
            return [a for a in self._activities if a["end"] >= since]

    def get_today(self) -> list[dict]:
        """Return today's activities."""
        today = date.today().isoformat()
        with self._lock:
            return [a for a in self._activities if a["start"][:10] == today or a["end"][:10] == today]

    def get_range(self, start_date: str, end_date: str) -> list[dict]:
        """Return activities within date range (YYYY-MM-DD strings)."""
        with self._lock:
            return [
                a for a in self._activities
                if a["end"][:10] >= start_date and a["start"][:10] <= end_date
            ]

    def update_block_classification(self, index: int, activity: str, subcategory: str):
        """Update classification of a specific block (for fixing UNKNOWNs from dashboard)."""
        with self._lock:
            if 0 <= index < len(self._activities):
                self._activities[index]["activity"] = activity
                self._activities[index]["subcategory"] = subcategory
                self._save()

    def _close_last(self, now: str):
        """Close the last block with the given timestamp. Caller must hold lock."""
        block = self._activities[-1]
        block["end"] = now
        block["duration_minutes"] = _duration_minutes(block["start"], now)

    def _load(self) -> list:
        """Load from JSON file."""
        if not self._path.exists():
            return []
        try:
            text = self._path.read_text(encoding="utf-8")
            return json.loads(text) if text.strip() else []
        except (json.JSONDecodeError, OSError):
            return []

    def _save(self):
        """Save to JSON file."""
        self._path.write_text(
            json.dumps(self._activities, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )


def _now_iso() -> str:
    """Return current local time as ISO string (no timezone), truncated to seconds."""
    return datetime.now().replace(microsecond=0).isoformat()


def _duration_minutes(start: str, end: str) -> int:
    """Compute duration in whole minutes between two ISO timestamps."""
    dt_start = datetime.fromisoformat(start)
    dt_end = datetime.fromisoformat(end)
    return round((dt_end - dt_start).total_seconds() / 60)
