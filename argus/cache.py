"""Classification cache — persistent JSON key-value store."""

import json
import threading
from datetime import date
from pathlib import Path

from . import config


class ClassificationCache:
    """Manages the classification cache file.

    Cache maps app/domain keys to activity classifications.
    Format:
    {
        "Terminal": {
            "activity": "Work",
            "subcategory": "Coding",
            "classified_by": "gemini" or "manual",
            "date_added": "2025-02-06"
        },
        "Google Chrome | youtube.com": {
            "activity": "Leisure",
            "subcategory": "Video",
            "classified_by": "gemini",
            "date_added": "2025-02-06"
        }
    }
    """

    def __init__(self):
        """Load cache from disk, or create empty if not exists."""
        config.ensure_dirs()
        self._path = Path(config.CLASSIFICATIONS_FILE)
        self._lock = threading.Lock()
        self._cache = self._load()

    def lookup(self, cache_key: str) -> dict | None:
        """Look up a cache key. Returns the classification dict or None for cache miss."""
        with self._lock:
            return self._cache.get(cache_key)

    def store(self, cache_key: str, activity: str, subcategory: str,
              classified_by: str = "gemini"):
        """Store a classification. Never overwrites 'manual' entries with 'gemini'.
        Saves to disk immediately."""
        with self._lock:
            existing = self._cache.get(cache_key)
            if existing and existing.get("classified_by") == "manual" and classified_by == "gemini":
                return
            self._cache[cache_key] = {
                "activity": activity,
                "subcategory": subcategory,
                "classified_by": classified_by,
                "date_added": date.today().isoformat(),
            }
            self._save()

    def store_batch(self, classifications: list[dict]):
        """Store multiple classifications at once.
        Each dict has: cache_key, activity, subcategory, classified_by.
        Saves to disk once after all entries added."""
        with self._lock:
            for entry in classifications:
                cache_key = entry["cache_key"]
                classified_by = entry.get("classified_by", "gemini")
                existing = self._cache.get(cache_key)
                if existing and existing.get("classified_by") == "manual" and classified_by == "gemini":
                    continue
                self._cache[cache_key] = {
                    "activity": entry["activity"],
                    "subcategory": entry["subcategory"],
                    "classified_by": classified_by,
                    "date_added": date.today().isoformat(),
                }
            self._save()

    def get_all(self) -> dict:
        """Return all cache entries (for dashboard display)."""
        with self._lock:
            return dict(self._cache)

    def _load(self) -> dict:
        """Load from JSON file."""
        if not self._path.exists():
            return {}
        try:
            text = self._path.read_text(encoding="utf-8")
            return json.loads(text) if text.strip() else {}
        except (json.JSONDecodeError, OSError):
            return {}

    def _save(self):
        """Save to JSON file (pretty-printed for user editing)."""
        self._path.write_text(
            json.dumps(self._cache, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
