#!/usr/bin/env bash
set -euo pipefail

SIGN_ID="Developer ID Application: Paul Schneider (7WJ3GS2MUC)"

echo "==> Building Argus..."
./venv/bin/python -m PyInstaller Argus.spec --noconfirm

echo "==> Signing with: $SIGN_ID"
codesign --force --deep --sign "$SIGN_ID" dist/Argus.app

echo "==> Done. dist/Argus.app is ready."
