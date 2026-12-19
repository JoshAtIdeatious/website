#!/bin/bash
# Starts Makin' Stuff's local server with whichever Python 3 this Mac has.
cd "$(dirname "$0")"
for py in /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  # /usr/bin/python3 is only a stub until Apple's developer tools are installed, so check it really runs.
  if [ -x "$py" ] && "$py" -c "import http.server" >/dev/null 2>&1; then
    exec "$py" server.py
  fi
done
osascript -e 'display alert "Makin Stuff needs Python 3" message "Install it from python.org (or run: xcode-select --install), then open Makin Stuff again."'
