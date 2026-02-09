"""Nudge agent — AI-powered context-aware macOS notifications during leisure time."""

import logging
import random
import subprocess
import time
from datetime import datetime, timedelta

import requests

from . import config

log = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Fallback messages (used when Gemini API fails)
# ---------------------------------------------------------------------------

_FALLBACK_MESSAGES = [
    "Just a quick check-in. Want to switch back to something productive?",
    "Finish this one and come back?",
    "One more minute, then back to it?",
    "Quick break is over. You've got this.",
    "Time to come back. You'll feel better about it.",
    "It's been a while. Even 15 minutes of work would shift the momentum.",
    "The longer this goes, the harder the switch. Start small.",
    "Whenever you're ready to switch back.",
]

# ---------------------------------------------------------------------------
# Gemini nudge persona system prompt
# ---------------------------------------------------------------------------

_NUDGE_SYSTEM_PROMPT = """\
You are a friendly productivity coach embedded in a time-tracking app called Argus. \
You send short notification messages to gently nudge the user back to work when they've \
drifted into leisure apps too long.

RULES:
1. Be warm, not preachy. You're a friend tapping them on the shoulder, not a boss.
2. Be specific. Reference what they're actually doing ("that Twitter thread", "the YouTube \
rabbit hole") and what they could return to ("you were in the middle of coding", "that \
design doc is still open").
3. Keep it to 1-2 short sentences. This is a macOS notification — it needs to fit.
4. Never scold or guilt-trip. Assume they meant to take a quick break and just lost track.
5. Make the return to work feel easy. Suggest a tiny first step: "Just open the file", \
"Start with one small task", "Pick up where you left off in [app]".
6. Vary your tone. Sometimes playful, sometimes matter-of-fact, sometimes encouraging. \
Don't sound like a robot repeating the same pattern.
7. If this is nudge #2 or #3, be a bit more direct — they've already been reminded once.
8. Use "you" and "we", never "I".

OUTPUT: Write ONLY the notification message. No quotes, no labels, no preamble."""


class NudgeAgent:
    """Context-aware notification system with AI-generated messages.

    Timing:
    - 5 min grace period at start of leisure session (no nudges)
    - After grace, nudges every 5 min
    - Max 3 nudges per continuous leisure session
    - Counter resets when user returns to Work

    Uses Gemini API for personalized messages, falls back to static pool on failure.
    """

    def __init__(self, logger):
        """Takes an ActivityLogger instance."""
        self._logger = logger
        self._last_nudge_time: float = 0.0
        self._nudge_session_count: int = 0
        self._in_leisure_session: bool = False

    def check_and_nudge(self, current_activity: str, current_app: str | None,
                        current_domain: str | None, current_title: str | None = None):
        """Main entry point. Called periodically by the app loop."""
        # Reset session counter when user returns to Work
        if current_activity == "Work":
            if self._in_leisure_session:
                self._nudge_session_count = 0
                self._in_leisure_session = False
            return

        # Only nudge during Leisure or Other
        if current_activity not in ("Leisure", "Other"):
            self._in_leisure_session = False
            return

        self._in_leisure_session = True

        # Max nudges per session
        if self._nudge_session_count >= config.NUDGE_MAX_PER_SESSION:
            return

        # Respect interval between nudges
        if (time.time() - self._last_nudge_time) < config.NUDGE_INTERVAL:
            return

        # Get activity history
        cutoff = (datetime.now() - timedelta(seconds=config.NUDGE_CONTEXT_WINDOW)).isoformat()
        history = self._logger.get_activities(since=cutoff)

        # Context reset after 6+ hours AFK/OFF
        if self._context_should_reset(history):
            history = []

        minutes_in_leisure = self._minutes_in_current_leisure(history)

        # Grace period
        if minutes_in_leisure < config.NUDGE_GRACE_MINUTES:
            return

        # Lunch time: 12:00-13:30 is sacred
        if self._is_lunch_time():
            return

        # Just finished a long work block (60+ min)? Extra grace
        last_work = self._last_work_block(history)
        if last_work and last_work["duration_minutes"] >= 60 and minutes_in_leisure < 20:
            return

        # End of day acknowledgment (no nudge, just silence)
        now = datetime.now()
        if now.hour >= 17 and self._total_work_minutes_today(history) >= 300:
            return

        # Generate and send message
        message = self._generate_ai_message(current_app, current_domain,
                                            current_title, minutes_in_leisure, history)
        if message:
            self._send_notification(message)
            self._last_nudge_time = time.time()
            self._nudge_session_count += 1

    def _generate_ai_message(self, current_app: str | None, current_domain: str | None,
                             current_title: str | None,
                             minutes_in_leisure: int, history: list[dict]) -> str | None:
        """Generate a nudge using Gemini API. Falls back to static messages on failure."""
        try:
            context = self._build_context(current_app, current_domain, current_title,
                                          minutes_in_leisure, history)
            message = self._call_gemini_text(context)
            if message:
                return message
        except Exception as exc:
            log.warning("AI nudge generation failed: %s", exc)

        # Fallback to static messages
        return random.choice(_FALLBACK_MESSAGES)

    def _build_context(self, current_app: str | None, current_domain: str | None,
                       current_title: str | None,
                       minutes_in_leisure: int, history: list[dict]) -> str:
        """Build rich context string for the AI prompt."""
        now = datetime.now()
        today = now.date().isoformat()
        parts = []

        # -- What they're doing right now --
        parts.append("RIGHT NOW:")
        if current_domain:
            parts.append(f"  Site: {current_domain}")
        if current_app:
            parts.append(f"  App: {current_app}")
        if current_title:
            # Truncate very long titles
            title = current_title[:120] + "..." if len(current_title) > 120 else current_title
            parts.append(f"  Window: {title}")
        parts.append(f"  Time in leisure: {minutes_in_leisure} minutes")
        parts.append(f"  Clock: {now.strftime('%I:%M %p')}")

        # -- What they were working on before --
        last_work = self._last_work_block(history)
        if last_work:
            parts.append("")
            parts.append("BEFORE THIS BREAK:")
            work_app = last_work.get("app", "unknown")
            work_title = last_work.get("window_title", "")
            work_sub = last_work.get("subcategory", "")
            parts.append(f"  App: {work_app}" + (f" ({work_sub})" if work_sub else ""))
            if work_title:
                wt = work_title[:120] + "..." if len(work_title) > 120 else work_title
                parts.append(f"  Window: {wt}")
            parts.append(f"  Duration: {last_work.get('duration_minutes', 0)} min")
            # How long ago
            try:
                work_end = datetime.fromisoformat(last_work["end"])
                mins_ago = int((now - work_end).total_seconds() / 60)
                parts.append(f"  Ended: {mins_ago} min ago")
            except (KeyError, ValueError):
                pass

        # -- Today's shape --
        work_mins = self._total_work_minutes_today(history)
        leisure_sessions = self._count_leisure_sessions_today(history)
        leisure_mins = sum(
            b.get("duration_minutes", 0) for b in history
            if b["activity"] in ("Leisure", "Other") and b["start"][:10] == today
        )
        parts.append("")
        parts.append("TODAY:")
        parts.append(f"  Work: {work_mins} min")
        parts.append(f"  Leisure: {leisure_mins} min ({leisure_sessions} sessions)")
        parts.append(f"  Nudge #{self._nudge_session_count + 1} this leisure session")

        # -- Recent app trail (last 5 non-AFK/OFF blocks) --
        recent = [b for b in history[-10:] if b["activity"] not in ("AFK", "OFF")][-5:]
        if recent:
            parts.append("")
            parts.append("RECENT ACTIVITY:")
            for b in recent:
                app = b.get("app", "?")
                cat = b.get("activity", "?")
                mins = b.get("duration_minutes", 0)
                parts.append(f"  {app} ({cat}) — {mins}min")

        return "\n".join(parts)

    def _count_leisure_sessions_today(self, history: list[dict]) -> int:
        """Count distinct leisure sessions today (consecutive leisure blocks = 1 session)."""
        today = datetime.now().date().isoformat()
        count = 0
        in_leisure = False
        for b in history:
            if b["start"][:10] != today:
                continue
            if b["activity"] in ("Leisure", "Other"):
                if not in_leisure:
                    count += 1
                    in_leisure = True
            else:
                in_leisure = False
        return count

    def _call_gemini_text(self, context: str) -> str | None:
        """Call Gemini API with text-only prompt for nudge generation."""
        url = (f"https://generativelanguage.googleapis.com/v1beta/models/"
               f"{config.GEMINI_MODEL}:generateContent")
        headers = {
            "x-goog-api-key": config.GEMINI_API_KEY,
            "Content-Type": "application/json",
        }
        payload = {
            "contents": [{
                "parts": [{"text": _NUDGE_SYSTEM_PROMPT + "\n\n" + context}]
            }],
            "generation_config": {
                "max_output_tokens": 450,
            },
        }

        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=15)
            resp.raise_for_status()
            data = resp.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"].strip()
            # Sanity check: should be short, no JSON
            if len(text) > 200 or text.startswith("{") or text.startswith("["):
                return None
            # Ensure complete sentence — trim to last punctuation if needed
            if text and text[-1] not in ".?!\"'":
                for end in (".?!"):
                    idx = text.rfind(end)
                    if idx > 0:
                        text = text[:idx + 1]
                        break
                else:
                    text = text.rstrip(",; ") + "."
            return text
        except (requests.RequestException, KeyError, IndexError, ValueError) as exc:
            log.warning("Gemini nudge API failed: %s", exc)
            return None

    def _send_notification(self, message: str):
        """Send macOS notification via osascript."""
        escaped = message.replace("\\", "\\\\").replace('"', '\\"')
        script = f'display notification "{escaped}" with title "Argus" sound name "default"'
        try:
            subprocess.run(
                ["osascript", "-e", script],
                capture_output=True, timeout=10,
            )
            log.info("Nudge sent (#%d): %s", self._nudge_session_count + 1, message)
        except (subprocess.SubprocessError, OSError) as exc:
            log.warning("Failed to send notification: %s", exc)

    def _is_lunch_time(self) -> bool:
        now = datetime.now()
        lunch_start = now.replace(hour=12, minute=0, second=0, microsecond=0)
        lunch_end = now.replace(hour=13, minute=30, second=0, microsecond=0)
        return lunch_start <= now <= lunch_end

    def _minutes_in_current_leisure(self, history: list[dict]) -> int:
        total = 0
        for block in reversed(history):
            if block["activity"] in ("Leisure", "Other"):
                total += block.get("duration_minutes", 0)
            else:
                break
        return total

    def _last_work_block(self, history: list[dict]) -> dict | None:
        in_current_leisure = True
        for block in reversed(history):
            if in_current_leisure and block["activity"] in ("Leisure", "Other"):
                continue
            in_current_leisure = False
            if block["activity"] == "Work":
                return block
        return None

    def _total_work_minutes_today(self, history: list[dict]) -> int:
        today = datetime.now().date().isoformat()
        return sum(
            block.get("duration_minutes", 0)
            for block in history
            if block["activity"] == "Work" and block["start"][:10] == today
        )

    def _context_should_reset(self, history: list[dict]) -> bool:
        afk_minutes = 0
        for block in reversed(history):
            if block["activity"] in ("AFK", "OFF"):
                afk_minutes += block.get("duration_minutes", 0)
            else:
                break
        return afk_minutes >= (config.NUDGE_CONTEXT_WINDOW / 60)
