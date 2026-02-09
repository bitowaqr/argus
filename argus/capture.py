import os
import subprocess
from datetime import datetime

from argus.config import SCREENSHOTS_DIR, ensure_dirs


def take_screenshot() -> str | None:
    """Take a silent screenshot, return the file path or None on failure."""
    ensure_dirs()
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    path = os.path.join(SCREENSHOTS_DIR, f"screenshot_{timestamp}.png")
    try:
        result = subprocess.run(
            ["screencapture", "-x", path],
            capture_output=True, timeout=10,
        )
        if result.returncode == 0 and os.path.exists(path):
            return path
    except Exception:
        pass
    return None


def cleanup_screenshots():
    """Delete all screenshots in the screenshots directory."""
    try:
        for name in os.listdir(SCREENSHOTS_DIR):
            filepath = os.path.join(SCREENSHOTS_DIR, name)
            if os.path.isfile(filepath):
                os.remove(filepath)
    except FileNotFoundError:
        pass
