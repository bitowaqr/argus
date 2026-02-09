# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller spec for Argus menu bar app."""

import os

block_cipher = None
project_root = os.path.abspath('.')

a = Analysis(
    ['run.py'],
    pathex=[project_root],
    binaries=[],
    datas=[
        ('icon.png', '.'),
        ('dashboard/templates', 'dashboard/templates'),
        ('dashboard/static', 'dashboard/static'),
    ],
    hiddenimports=[
        'rumps',
        'requests',
        'certifi',
        'argus',
        'argus.app',
        'argus.cache',
        'argus.capture',
        'argus.classifier',
        'argus.config',
        'argus.logger',
        'argus.monitor',
        'argus.nudge',
        'dashboard',
        'dashboard.server',
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=['tkinter', 'unittest', 'pydoc'],
    noarchive=False,
    optimize=0,
    cipher=block_cipher,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='Argus',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='Argus',
)

app = BUNDLE(
    coll,
    name='Argus.app',
    icon='Argus.icns',
    bundle_identifier='com.argus.timetracker',
    info_plist={
        'CFBundleName': 'Argus',
        'CFBundleDisplayName': 'Argus',
        'CFBundleVersion': '1.0.0',
        'CFBundleShortVersionString': '1.0.0',
        'LSUIElement': True,
        'NSAppleEventsUsageDescription': 'Argus needs Apple Events for window detection and notifications.',
    },
)
