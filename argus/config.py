import os
import sys

# Paths
DATA_DIR = os.path.expanduser("~/.argus")
ACTIVITIES_FILE = os.path.join(DATA_DIR, "activities.json")
CLASSIFICATIONS_FILE = os.path.join(DATA_DIR, "classifications.json")
SCREENSHOTS_DIR = os.path.join(DATA_DIR, "screenshots")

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

# Polling & detection
POLL_INTERVAL = 60                # seconds between active window checks
CHANGE_CONFIRM_POLLS = 2          # consecutive polls to confirm activity change
AFK_THRESHOLD = 300               # seconds idle before AFK (5 min)

# Gemini API
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")
GEMINI_MODEL = "gemini-3-flash-preview"
GEMINI_FALLBACK_MODEL = "gemini-2.5-flash-lite"
GEMINI_RESOLUTION = "MEDIA_RESOLUTION_LOW"
API_BATCH_INTERVAL = 300          # seconds between batch API calls (5 min)
API_DAILY_COST_CAP = 1.00        # USD daily cap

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
