"""Gemini API classifier — batches unknown app/domain combos and classifies them."""

import base64
import json
import logging
import os
import time

import requests

from . import config

log = logging.getLogger(__name__)

_PROMPT = """\
You are classifying computer activities. For each item below, determine the activity type and subcategory.

Activity must be exactly one of: Work, Leisure, Other
Subcategory should be a short descriptive label (e.g., Coding, Email, Video, Social Media, \
Research, Reading, Communication, Gaming, Music, Shopping, News, Documentation, Design, \
Spreadsheets, Writing, Browsing).

Respond with a JSON array containing one object per item, in order:
[{"item": 1, "activity": "Work", "subcategory": "Coding"}, ...]

Items to classify:
"""

_VALID_ACTIVITIES = {"Work", "Leisure", "Other"}


class Classifier:
    """Manages queued unknowns and batch Gemini API calls.

    When the cache misses, the app queues the unknown with a screenshot.
    Every API_BATCH_INTERVAL seconds, all queued unknowns are sent in ONE
    Gemini API call with all screenshots + metadata.
    """

    def __init__(self, cache):
        """Takes a ClassificationCache instance."""
        self._cache = cache
        self._queue: list[dict] = []
        self._queued_keys: set[str] = set()
        self._retry_after: dict[str, float] = {}
        self._last_api_call: float = 0.0
        self._daily_cost: float = 0.0
        self._cost_reset_date: str = ""

    def queue_unknown(self, cache_key: str, app: str, domain: str | None,
                      window_title: str, screenshot_path: str | None):
        """Add an unknown to the batch queue. Skip duplicates (same cache_key)."""
        if cache_key in self._queued_keys:
            return
        if time.time() < self._retry_after.get(cache_key, 0):
            return
        self._queue.append({
            "cache_key": cache_key,
            "app": app,
            "domain": domain,
            "title": window_title,
            "screenshot_path": screenshot_path,
        })
        self._queued_keys.add(cache_key)

    def should_process_batch(self) -> bool:
        """True if queue is non-empty AND enough time has passed since last API call."""
        if not self._queue:
            return False
        return (time.time() - self._last_api_call) >= config.API_BATCH_INTERVAL

    def process_batch(self) -> list[dict]:
        """Send all queued unknowns to Gemini in ONE API call.

        Returns list of classification results: [{cache_key, activity, subcategory}, ...].
        On success, stores results in cache.
        On failure, returns empty list (caller logs as UNKNOWN).
        Clears the queue and cleans up screenshots after processing.
        """
        if not self._queue:
            return []

        if not config.GEMINI_API_KEY:
            log.warning("Gemini API key is not configured; skipping %d queued items", len(self._queue))
            self._mark_retry_later(self._queue)
            self._cleanup(self._queue)
            self._queue.clear()
            self._queued_keys.clear()
            return []

        self._reset_daily_cost_if_needed()
        if self._daily_cost >= config.API_DAILY_COST_CAP:
            log.warning("Daily cost cap reached ($%.2f), skipping batch", self._daily_cost)
            self._mark_retry_later(self._queue)
            self._cleanup(self._queue)
            self._queue.clear()
            self._queued_keys.clear()
            return []

        items = list(self._queue)
        self._queue.clear()
        self._queued_keys.clear()
        self._last_api_call = time.time()

        payload = self._build_request(items)
        response_json = self._call_gemini(payload)

        if response_json is None:
            log.error("Gemini API call failed, %d items unclassified", len(items))
            self._mark_retry_later(items)
            self._cleanup(items)
            return []

        results = self._parse_response(response_json, items)

        # Store successful classifications in cache
        cache_entries = [
            {"cache_key": r["cache_key"], "activity": r["activity"],
             "subcategory": r["subcategory"], "classified_by": "gemini"}
            for r in results if r["activity"] != "UNKNOWN"
        ]
        if cache_entries:
            self._cache.store_batch(cache_entries)

        self._cleanup(items)
        return results

    def _build_request(self, items: list[dict]) -> dict:
        """Build the Gemini API request payload.

        Each item gets a text part with metadata, and optionally an inline
        base64 image part. Uses MEDIA_RESOLUTION_LOW (260 tokens/image).
        """
        parts: list[dict] = [{"text": _PROMPT}]

        for i, item in enumerate(items, 1):
            # Text metadata for this item
            meta = f"Item {i}: App={item['app']}"
            if item["domain"]:
                meta += f", Domain={item['domain']}"
            if item["title"]:
                meta += f", Title={item['title']}"
            parts.append({"text": meta})

            # Screenshot as inline base64 (if available and readable)
            path = item.get("screenshot_path")
            if path and os.path.isfile(path):
                try:
                    with open(path, "rb") as f:
                        b64 = base64.b64encode(f.read()).decode("ascii")
                    parts.append({
                        "inline_data": {
                            "mime_type": "image/png",
                            "data": b64,
                        }
                    })
                except OSError:
                    log.warning("Failed to read screenshot: %s", path)

        return {
            "contents": [{"parts": parts}],
            "generation_config": {
                "media_resolution": config.GEMINI_RESOLUTION,
                "response_mime_type": "application/json",
            },
        }

    def _parse_response(self, response_json: dict, items: list[dict]) -> list[dict]:
        """Parse Gemini response into list of {cache_key, activity, subcategory}.

        Handles malformed responses gracefully: unparseable items get UNKNOWN.
        """
        results: list[dict] = []

        # Extract text from the response
        try:
            text = response_json["candidates"][0]["content"]["parts"][0]["text"]
            classifications = json.loads(text)
        except (KeyError, IndexError, json.JSONDecodeError, TypeError) as exc:
            log.error("Failed to parse Gemini response: %s", exc)
            return [
                {"cache_key": item["cache_key"], "activity": "UNKNOWN", "subcategory": None}
                for item in items
            ]

        # Build a lookup: item number -> classification
        by_item: dict[int, dict] = {}
        if isinstance(classifications, list):
            for entry in classifications:
                if isinstance(entry, dict) and "item" in entry:
                    by_item[entry["item"]] = entry

        # Match each queued item to its classification
        for i, item in enumerate(items, 1):
            entry = by_item.get(i)
            if entry is None:
                results.append({
                    "cache_key": item["cache_key"],
                    "activity": "UNKNOWN",
                    "subcategory": None,
                })
                continue

            activity = entry.get("activity", "")
            subcategory = entry.get("subcategory", "")

            if activity not in _VALID_ACTIVITIES:
                activity = "UNKNOWN"
                subcategory = None

            results.append({
                "cache_key": item["cache_key"],
                "activity": activity,
                "subcategory": subcategory or None,
            })

        return results

    def _call_gemini(self, payload: dict, model: str | None = None) -> dict | None:
        """Make the actual API call. Returns response JSON or None on failure.

        Tries the primary model first, then falls back to the fallback model.
        """
        model = model or config.GEMINI_MODEL
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        headers = {
            "x-goog-api-key": config.GEMINI_API_KEY,
            "Content-Type": "application/json",
        }

        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=60)
            resp.raise_for_status()
            return resp.json()
        except (requests.RequestException, ValueError) as exc:
            log.warning("Gemini API call failed (model=%s): %s", model, exc)

        # Fallback to secondary model (only if we haven't already tried it)
        if model != config.GEMINI_FALLBACK_MODEL:
            log.info("Trying fallback model: %s", config.GEMINI_FALLBACK_MODEL)
            return self._call_gemini(payload, model=config.GEMINI_FALLBACK_MODEL)

        return None

    def _cleanup(self, items: list[dict]):
        """Remove screenshot files after processing."""
        for item in items:
            path = item.get("screenshot_path")
            if path and os.path.isfile(path):
                try:
                    os.remove(path)
                except OSError:
                    pass

    def _mark_retry_later(self, items: list[dict]):
        """Suppress repeated queueing of the same failing key for a while."""
        retry_at = time.time() + config.CLASSIFICATION_RETRY_BACKOFF
        for item in items:
            cache_key = item.get("cache_key")
            if cache_key:
                self._retry_after[cache_key] = retry_at

    def _reset_daily_cost_if_needed(self):
        """Reset daily cost tracker at the start of a new day."""
        from datetime import date
        today = date.today().isoformat()
        if self._cost_reset_date != today:
            self._daily_cost = 0.0
            self._cost_reset_date = today
