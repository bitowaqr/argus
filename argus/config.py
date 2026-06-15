import json
import os
import sys

# Paths
DATA_DIR = os.path.expanduser("~/.argus")
ACTIVITIES_FILE = os.path.join(DATA_DIR, "activities.json")
CLASSIFICATIONS_FILE = os.path.join(DATA_DIR, "classifications.json")
SCREENSHOTS_DIR = os.path.join(DATA_DIR, "screenshots")
USER_CONFIG_FILE = os.path.join(DATA_DIR, "config.json")


def _load_user_config() -> dict:
    """Load optional runtime settings from ~/.argus/config.json."""
    try:
        with open(USER_CONFIG_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}


def _as_bool(value, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return default


def _as_int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _setting(name: str, default=None):
    env_name = "ARGUS_" + name.upper()
    if env_name in os.environ:
        return os.environ[env_name]
    return _USER_CONFIG.get(name, default)

def _get_resource_path(filename):
    """Resolve resource path — works in dev, PyInstaller, and py2app bundles."""
    if getattr(sys, 'frozen', False):
        # PyInstaller: _MEIPASS is the temp extraction dir
        base = getattr(sys, '_MEIPASS', None)
        if base:
            return os.path.join(base, filename)
        # py2app: RESOURCEPATH points to Contents/Resources/
        return os.path.join(os.environ.get('RESOURCEPATH', ''), filename)
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), filename)

ICON_PATH = _get_resource_path("icon.png")
_USER_CONFIG = _load_user_config()

# Polling & detection
POLL_INTERVAL = 60                # seconds between active window checks
CHANGE_CONFIRM_POLLS = 2          # consecutive polls to confirm activity change
AFK_THRESHOLD = 300               # seconds idle before AFK (5 min)

# Gemini API
GEMINI_API_KEY = (
    os.environ.get("GEMINI_API_KEY")
    or _USER_CONFIG.get("gemini_api_key")
    or _USER_CONFIG.get("GEMINI_API_KEY")
    or ""
)
GEMINI_MODEL = "gemini-3-flash-preview"
GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite"
GEMINI_RESOLUTION = "MEDIA_RESOLUTION_LOW"
API_BATCH_INTERVAL = 300          # seconds between batch API calls (5 min)
API_DAILY_COST_CAP = 1.00        # USD daily cap
CLASSIFICATION_RETRY_BACKOFF = _as_int(
    _setting("classification_retry_backoff_seconds", 3600),
    3600,
)

# Privacy-sensitive collection. Browser URL polling can be disabled to track
# browsers at app-level only. Screenshots are off by default; metadata-only
# classification avoids repeated macOS screen-capture prompts during browsing.
ENABLE_BROWSER_URL_POLLING = _as_bool(_setting("enable_browser_url_polling", True), True)
ENABLE_CLASSIFICATION_SCREENSHOTS = _as_bool(
    _setting("enable_classification_screenshots", False),
    False,
)
ENABLE_BROWSER_CLASSIFICATION_SCREENSHOTS = _as_bool(
    _setting("enable_browser_classification_screenshots", False),
    False,
)

# Nudge agent
NUDGE_GRACE_MINUTES = 5          # silence for first 5 min of leisure
NUDGE_INTERVAL = 300             # seconds between nudges once grace ends (5 min)
NUDGE_MAX_PER_SESSION = 3        # max nudges per continuous leisure session
NUDGE_CONTEXT_WINDOW = 21600     # seconds of history for context (6 hours)

# Dashboard
DASHBOARD_PORT = 5050

# Activity categories
CATEGORIES = ["Work", "Leisure", "Break", "AFK", "OFF", "UNKNOWN", "Other"]

# Browser app names (to detect when URL matters)
BROWSER_APPS = {
    "Google Chrome", "Safari", "Firefox", "Arc", "Brave Browser",
    "Microsoft Edge", "Opera", "Vivaldi", "Chromium", "Orion",
}

# Ensure data directories exist
def ensure_dirs():
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(SCREENSHOTS_DIR, exist_ok=True)
