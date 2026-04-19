"""Dashboard HTTP server — serves static files and API endpoints."""

import json
import os
import sys
import threading
from datetime import date, timedelta
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

from argus import config

# These get set by the app before starting the server
_logger = None
_cache = None
_app = None

def _get_dashboard_dir():
    """Find dashboard directory — works in dev and bundled .app."""
    if getattr(sys, 'frozen', False):
        base = getattr(sys, '_MEIPASS', None)
        if base:
            return os.path.join(base, 'dashboard')
    return os.path.dirname(__file__)

DASHBOARD_DIR = _get_dashboard_dir()
STATIC_DIR = os.path.join(DASHBOARD_DIR, "static")
TEMPLATES_DIR = os.path.join(DASHBOARD_DIR, "templates")


class DashboardHandler(SimpleHTTPRequestHandler):
    """Handles dashboard routes and API endpoints."""

    def log_message(self, format, *args):
        pass  # Suppress request logging

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == "/" or path == "/index.html":
            self._serve_file(os.path.join(TEMPLATES_DIR, "index.html"), "text/html")
        elif path.startswith("/static/"):
            rel = path[len("/static/"):]
            filepath = os.path.join(STATIC_DIR, rel)
            if os.path.isfile(filepath):
                content_type = self._guess_type(rel)
                self._serve_file(filepath, content_type)
            else:
                self._send_404()
        elif path == "/api/activities":
            self._handle_activities(query)
        elif path == "/api/classifications":
            self._handle_classifications()
        elif path == "/api/status":
            self._handle_status()
        elif path == "/api/stats":
            self._handle_stats(query)
        else:
            self._send_404()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/classifications/update":
            self._handle_classification_update()
        elif path == "/api/toggle":
            self._handle_toggle()
        else:
            self._send_404()

    def _handle_activities(self, query):
        if _logger is None:
            self._send_json([])
            return

        range_val = query.get("range", ["today"])[0]
        today = date.today()

        if range_val == "day":
            day_str = query.get("date", [today.isoformat()])[0]
            activities = _logger.get_range(day_str, day_str)
        elif range_val == "today":
            activities = _logger.get_today()
        elif range_val == "week":
            start = (today - timedelta(days=6)).isoformat()
            activities = _logger.get_range(start, today.isoformat())
        elif range_val == "month":
            start = (today - timedelta(days=29)).isoformat()
            activities = _logger.get_range(start, today.isoformat())
        elif range_val == "all":
            activities = _logger.get_activities()
        else:
            start = query.get("start", [None])[0]
            end = query.get("end", [None])[0]
            if start and end:
                activities = _logger.get_range(start, end)
            else:
                activities = _logger.get_today()

        self._send_json(activities)

    def _handle_classifications(self):
        if _cache is None:
            self._send_json({})
            return
        data = _cache.get_all()
        # Include UNKNOWN apps from activity log that have no cache entry
        if _logger:
            from argus.monitor import get_cache_key
            for block in _logger.get_activities():
                if block["activity"] != "UNKNOWN":
                    continue
                bk = get_cache_key(block.get("app", ""), block.get("domain"))
                if bk and bk not in data:
                    data[bk] = {
                        "activity": "UNKNOWN",
                        "subcategory": block.get("subcategory", ""),
                        "classified_by": "unclassified",
                        "date_added": block["start"][:10],
                    }
        self._send_json(data)

    def _handle_status(self):
        armed = _app._armed if _app else False
        on_break = _app._break_active if _app else False
        data = {"armed": armed, "on_break": on_break}
        if on_break and _app._break_end_time:
            import time as _time
            remaining = max(0, int(_app._break_end_time - _time.time()))
            data["break_remaining"] = remaining
        self._send_json(data)

    def _handle_toggle(self):
        if _app:
            if _app._break_active:
                _app._end_break()
                self._send_json({"armed": _app._armed, "on_break": False})
                return
            _app._armed = not _app._armed
            _app._update_title()
            if _app._armed:
                import time as _time
                _app._last_poll_time = _time.time()
                _app.logger.backfill_off()
                import logging
                logging.getLogger("argus").info("Tracking resumed (via dashboard)")
            else:
                _app.logger.close_current_block()
                _app._current_key = None
                _app._pending_change = None
                _app._pending_count = 0
                import logging
                logging.getLogger("argus").info("Tracking paused (via dashboard)")
            self._send_json({"armed": _app._armed, "on_break": False})
        else:
            self._send_json({"error": "App not available"}, status=500)

    def _handle_stats(self, query):
        # Stats are computed client-side, but provide raw data if needed
        if _logger is None:
            self._send_json({})
            return
        self._send_json({"status": "ok"})

    def _handle_classification_update(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            body = json.loads(self.rfile.read(length))
            key = body.get("key", "")
            activity = body.get("activity", "")
            subcategory = body.get("subcategory", "")

            if not key or not activity:
                self._send_json({"error": "Missing key or activity"}, status=400)
                return

            if _cache:
                _cache.store(key, activity, subcategory, classified_by="manual")

            # Retroactively update existing UNKNOWN blocks with this cache key
            if _logger and activity != "UNKNOWN":
                from argus.monitor import get_cache_key
                activities = _logger.get_activities()
                for i, block in enumerate(activities):
                    if block["activity"] != "UNKNOWN":
                        continue
                    bk = get_cache_key(block.get("app", ""), block.get("domain"))
                    if bk == key:
                        _logger.update_block_classification(i, activity, subcategory)

            self._send_json({"ok": True})
        except (json.JSONDecodeError, ValueError) as e:
            self._send_json({"error": str(e)}, status=400)

    def _serve_file(self, filepath, content_type):
        try:
            with open(filepath, "rb") as f:
                data = f.read()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(data)
        except FileNotFoundError:
            self._send_404()

    def _send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def _send_404(self):
        self.send_response(404)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(b"Not Found")

    def _guess_type(self, filename):
        if filename.endswith(".css"):
            return "text/css"
        if filename.endswith(".js"):
            return "application/javascript"
        if filename.endswith(".html"):
            return "text/html"
        if filename.endswith(".png"):
            return "image/png"
        if filename.endswith(".svg"):
            return "image/svg+xml"
        if filename.endswith(".ico"):
            return "image/x-icon"
        return "application/octet-stream"


def start_server(logger, cache, port=None, app=None):
    """Start the dashboard server in a background thread."""
    global _logger, _cache, _app
    _logger = logger
    _cache = cache
    _app = app

    port = port or config.DASHBOARD_PORT

    class ReusableHTTPServer(HTTPServer):
        allow_reuse_address = True

    server = ReusableHTTPServer(("127.0.0.1", port), DashboardHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server
