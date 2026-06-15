import subprocess
from urllib.parse import urlparse

from argus import config

# AppleScript URL commands per browser
_CHROMIUM_BROWSERS = {
    "Google Chrome", "Brave Browser", "Microsoft Edge",
    "Vivaldi", "Chromium", "Opera",
}


def get_active_window() -> dict:
    """Return active window info: app, title, url, domain."""
    app = _osascript(
        'tell application "System Events" to get name of first application process '
        'whose frontmost is true'
    )
    title = _osascript(
        'tell application "System Events" to get name of front window of '
        '(first application process whose frontmost is true)'
    )
    url = None
    domain = None

    if app in config.BROWSER_APPS and config.ENABLE_BROWSER_URL_POLLING:
        url = _get_browser_url(app, title)
        if url:
            domain = extract_domain(url)

    return {"app": app, "title": title, "url": url, "domain": domain}


def get_idle_time() -> float:
    """Return seconds since last user input via IOKit HIDIdleTime."""
    try:
        result = subprocess.run(
            ["ioreg", "-c", "IOHIDSystem"],
            capture_output=True, text=True, timeout=5,
        )
        for line in result.stdout.splitlines():
            if "HIDIdleTime" in line and "=" in line:
                raw = line.split("=")[-1].strip()
                return int(raw) / 1_000_000_000
    except Exception:
        pass
    return 0.0


def get_cache_key(app: str, domain: str | None) -> str:
    """Generate classification cache key."""
    if app in config.BROWSER_APPS and domain:
        return f"{app} | {domain}"
    return app


def extract_domain(url: str) -> str | None:
    """Extract subdomain.domain from URL, stripping www. prefix."""
    if not url:
        return None
    try:
        hostname = urlparse(url).hostname
        if not hostname:
            return None
        if hostname.startswith("www."):
            hostname = hostname[4:]
        return hostname
    except Exception:
        return None


def _osascript(script: str) -> str:
    """Run an AppleScript snippet, return stdout or empty string."""
    try:
        result = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True, text=True, timeout=5,
        )
        return result.stdout.strip() if result.returncode == 0 else ""
    except Exception:
        return ""


def _get_browser_url(app: str, title: str) -> str | None:
    """Get the current URL from a browser app."""
    if app in _CHROMIUM_BROWSERS:
        url = _osascript(
            f'tell application "{app}" to get URL of active tab of front window'
        )
    elif app == "Safari":
        url = _osascript(
            'tell application "Safari" to get URL of front document'
        )
    elif app == "Arc":
        url = _osascript(
            'tell application "Arc" to get URL of active tab of front window'
        )
    elif app == "Orion":
        url = _osascript(
            'tell application "Orion" to get URL of active tab of front window'
        )
    elif app == "Firefox":
        # Firefox lacks AppleScript URL support; no reliable extraction
        return None
    else:
        return None

    return url if url else None
