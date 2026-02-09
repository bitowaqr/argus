#!/usr/bin/env python3
"""Launch Argus time tracker."""

import os
import sys

# Ensure we can import from the project root
project_root = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, project_root)

# Load .env file if present (for GEMINI_API_KEY etc.)
env_path = os.path.join(project_root, '.env')
if os.path.isfile(env_path):
    with open(env_path) as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith('#') and '=' in line:
                key, _, value = line.partition('=')
                os.environ.setdefault(key.strip(), value.strip())

from argus.app import main

if __name__ == "__main__":
    main()
