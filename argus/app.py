"""Argus — macOS menu bar app for automatic time tracking."""

import logging
import os
import subprocess
import threading
import time
import webbrowser

import rumps

from argus import config
from argus.cache import ClassificationCache
from argus.capture import take_screenshot
from argus.classifier import Classifier
from argus.logger import ActivityLogger
from argus.monitor import get_active_window, get_cache_key, get_idle_time
from argus.nudge import NudgeAgent

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(name)s] %(levelname)s: %(message)s",
    handlers=[logging.StreamHandler()],
)
log = logging.getLogger("argus")


class ArgusApp(rumps.App):
    def __init__(self):
        super().__init__(
            "Argus",
            icon=config.ICON_PATH if os.path.exists(config.ICON_PATH) else None,
            quit_button=None,
        )
        config.ensure_dirs()

        # Core components
        self.cache = ClassificationCache()
        self.logger = ActivityLogger()
        self.classifier = Classifier(self.cache)
        self.nudge = NudgeAgent(self.logger)

        # State for change confirmation
        self._pending_change = None  # (cache_key, window_info) awaiting confirmation
        self._pending_count = 0       # consecutive polls with same pending change
        self._current_key = None      # confirmed current activity cache key
        self._last_poll_time = time.time()  # for sleep/wake detection
        self._armed = True            # tracking on/off toggle

        # Break timer state
        self._break_active = False
        self._break_end_time = None
        self._break_duration = 0

        # Backfill OFF time from last run
        self.logger.backfill_off()
        log.info("Argus started. OFF time backfilled.")

        # Start dashboard server
        from dashboard.server import start_server
        self._server = start_server(self.logger, self.cache, app=self)
        log.info("Dashboard running at http://localhost:%d", config.DASHBOARD_PORT)

        # Menu items
        self._toggle_item = rumps.MenuItem("Armed", callback=self._toggle_tracking)
        self._break_item = rumps.MenuItem("Take Break", callback=self._break_clicked)
        self._break_item[" 15 minutes"] = rumps.MenuItem(" 15 minutes", callback=lambda _: self._start_break(15))
        self._break_item[" 30 minutes"] = rumps.MenuItem(" 30 minutes", callback=lambda _: self._start_break(30))
        self._break_item[" 60 minutes"] = rumps.MenuItem(" 60 minutes", callback=lambda _: self._start_break(60))
        self._break_item["Custom..."] = rumps.MenuItem("Custom...", callback=self._custom_break)
        self.menu = [
            rumps.MenuItem("Open Dashboard", callback=self._open_dashboard),
            None,  # separator
            self._break_item,
            self._toggle_item,
            None,
            rumps.MenuItem("Quit Argus", callback=self._quit),
        ]
        self._update_title()

        # Start the main loop in a background thread
        self._running = True
        self._thread = threading.Thread(target=self._main_loop, daemon=True)
        self._thread.start()

    def _update_title(self):
        if self._armed:
            self.title = ""
            self._toggle_item.title = "Armed  ●"
        else:
            self.title = "off"
            self._toggle_item.title = "Off  ○"

    def _start_break(self, minutes):
        """Start a timed break."""
        if self._break_active:
            return
        self.logger.close_current_block()
        self._current_key = None
        self._pending_change = None
        self._pending_count = 0

        self.logger.start_block(
            activity="Break",
            subcategory=f"{minutes}min break",
            app=None,
            domain=None,
            window_title=None,
        )

        self._break_active = True
        self._break_end_time = time.time() + minutes * 60
        self._break_duration = minutes
        self._armed = False  # pause normal polling

        self.title = f"{minutes}m"
        self._toggle_item.title = "Break  ◉"
        log.info("Break started: %d minutes", minutes)

    def _end_break(self):
        """End the current break (called by timer or manually)."""
        if not self._break_active:
            return
        self._break_active = False
        self._break_end_time = None
        self._break_duration = 0

        self.logger.close_current_block()

        # Re-arm tracking
        self._armed = True
        self._last_poll_time = time.time()
        self._current_key = None
        self._pending_change = None
        self._pending_count = 0
        self._update_title()

        # Send notification
        self._send_notification("Break's over! Time to get back to it.")
        log.info("Break ended")

    def _break_clicked(self, _):
        """Clicking the break menu item during a break ends it."""
        if self._break_active:
            self._end_break()

    def _custom_break(self, _):
        """Show dialog for custom break duration."""
        try:
            result = subprocess.run(
                ["osascript", "-e",
                 'set T to text returned of (display dialog '
                 '"Break duration in minutes:" default answer "25" '
                 'with title "Argus Break")'],
                capture_output=True, text=True, timeout=30,
            )
            if result.returncode == 0 and result.stdout.strip():
                minutes = int(result.stdout.strip())
                if 1 <= minutes <= 480:
                    self._start_break(minutes)
        except (subprocess.SubprocessError, ValueError, OSError):
            pass

    def _send_notification(self, message):
        """Send macOS notification."""
        escaped = message.replace("\\", "\\\\").replace('"', '\\"')
        script = f'display notification "{escaped}" with title "Argus" sound name "default"'
        try:
            subprocess.run(["osascript", "-e", script], capture_output=True, timeout=10)
        except (subprocess.SubprocessError, OSError):
            pass

    def _toggle_tracking(self, _):
        if self._break_active:
            self._end_break()
            return
        self._armed = not self._armed
        self._update_title()
        if self._armed:
            self._last_poll_time = time.time()
            self.logger.backfill_off()
            log.info("Tracking resumed")
        else:
            self.logger.close_current_block()
            self._current_key = None
            self._pending_change = None
            self._pending_count = 0
            log.info("Tracking paused")

    def _open_dashboard(self, _):
        webbrowser.open(f"http://localhost:{config.DASHBOARD_PORT}")

    def _quit(self, _):
        self._running = False
        self.logger.close_current_block()
        log.info("Argus shutting down.")
        rumps.quit_application()

    def _main_loop(self):
        """Main polling loop — runs every POLL_INTERVAL seconds."""
        while self._running:
            try:
                # Break timer check
                if self._break_active:
                    self.logger.extend_current_block()
                    if time.time() >= self._break_end_time:
                        self._end_break()
                    else:
                        remaining = int((self._break_end_time - time.time()) / 60)
                        self.title = f"{remaining + 1}m"
                    time.sleep(config.POLL_INTERVAL)
                    continue

                if self._armed:
                    # Sleep/wake detection: if time since last poll is way too long,
                    # the system slept. Insert OFF block for the gap.
                    now = time.time()
                    elapsed = now - self._last_poll_time
                    if elapsed > config.POLL_INTERVAL * 3:
                        log.info("Sleep detected (%.0fs gap). Inserting OFF block.", elapsed)
                        # Don't close_current_block() here — that would set the
                        # block's end to NOW (wake time), erasing the sleep gap.
                        # The block's end is already ~correct from the last poll
                        # before sleep.  backfill_off() will insert an OFF block
                        # covering the gap between that end and now.
                        self.logger.backfill_off()
                        self._current_key = None
                        self._pending_change = None
                        self._pending_count = 0
                    self._last_poll_time = now

                    self._poll()

                    # Check if batch classification should run
                    if self.classifier.should_process_batch():
                        results = self.classifier.process_batch()
                        self._apply_batch_results(results)

                    # Nudge check (agent handles its own timing/cooldowns)
                    current = self.logger.get_current_block()
                    if current:
                        self.nudge.check_and_nudge(
                            current["activity"],
                            current.get("app"),
                            current.get("domain"),
                            current.get("window_title"),
                        )

            except Exception:
                log.exception("Error in main loop")

            time.sleep(config.POLL_INTERVAL)

    def _poll(self):
        """Single poll cycle: check active window and idle state."""
        # Check idle time first
        idle = get_idle_time()
        if idle >= config.AFK_THRESHOLD:
            self._handle_afk()
            return

        # Get active window info
        window = get_active_window()
        if not window["app"]:
            return  # couldn't get window info

        cache_key = get_cache_key(window["app"], window.get("domain"))

        # Same activity as current? Extend the block.
        if cache_key == self._current_key:
            self.logger.extend_current_block()
            self._pending_change = None
            self._pending_count = 0
            return

        # Different activity — apply change confirmation (2 consecutive polls)
        if self._pending_change and self._pending_change[0] == cache_key:
            self._pending_count += 1
        else:
            self._pending_change = (cache_key, window)
            self._pending_count = 1

        if self._pending_count < config.CHANGE_CONFIRM_POLLS:
            # Not confirmed yet — extend current block (only if one exists)
            if self._current_key is not None:
                self.logger.extend_current_block()
            return

        # Change confirmed! Start new activity.
        self._pending_change = None
        self._pending_count = 0
        self._current_key = cache_key

        # Look up classification in cache
        classification = self.cache.lookup(cache_key)

        if classification:
            # Cache hit — start new block with known classification
            self.logger.start_block(
                activity=classification["activity"],
                subcategory=classification.get("subcategory"),
                app=window["app"],
                domain=window.get("domain"),
                window_title=window.get("title"),
            )
            log.info("Activity: %s (%s/%s)", cache_key,
                     classification["activity"], classification.get("subcategory"))
        else:
            # Cache miss — queue for classification. Screenshots are opt-in
            # because screen capture can trigger repeated macOS privacy prompts.
            screenshot = self._maybe_take_classification_screenshot(window)
            self.classifier.queue_unknown(
                cache_key=cache_key,
                app=window["app"],
                domain=window.get("domain"),
                window_title=window.get("title", ""),
                screenshot_path=screenshot,
            )
            # Start block as UNKNOWN for now
            self.logger.start_block(
                activity="UNKNOWN",
                subcategory=None,
                app=window["app"],
                domain=window.get("domain"),
                window_title=window.get("title"),
            )
            log.info("Queued unknown: %s", cache_key)

    def _maybe_take_classification_screenshot(self, window: dict) -> str | None:
        """Take a classification screenshot only when explicitly enabled."""
        is_browser = window.get("app") in config.BROWSER_APPS
        if is_browser:
            if not config.ENABLE_BROWSER_CLASSIFICATION_SCREENSHOTS:
                return None
        elif not config.ENABLE_CLASSIFICATION_SCREENSHOTS:
            return None
        return take_screenshot()

    def _handle_afk(self):
        """Handle idle/AFK state."""
        current = self.logger.get_current_block()
        if current and current["activity"] != "AFK":
            self.logger.start_block(
                activity="AFK",
                subcategory=None,
                app=None,
                domain=None,
                window_title=None,
            )
            self._current_key = None
            self._pending_change = None
            self._pending_count = 0
            log.info("User is AFK")

    def _apply_batch_results(self, results: list[dict]):
        """After batch classification, update any UNKNOWN blocks with results."""
        if not results:
            return

        # Build lookup from cache_key -> classification
        classified = {
            r["cache_key"]: r for r in results if r["activity"] != "UNKNOWN"
        }

        if not classified:
            return

        # Scan all activities and update UNKNOWN blocks whose cache_key now has a classification
        activities = self.logger.get_activities()
        for i, block in enumerate(activities):
            if block["activity"] != "UNKNOWN":
                continue
            key = get_cache_key(block.get("app", ""), block.get("domain"))
            if key in classified:
                r = classified[key]
                self.logger.update_block_classification(
                    index=i,
                    activity=r["activity"],
                    subcategory=r.get("subcategory"),
                )

        log.info("Batch classified %d items (%d successful)",
                 len(results), len(classified))


def main():
    """Entry point."""
    app = ArgusApp()
    app.run()


if __name__ == "__main__":
    main()
