#!/bin/bash
# Double-click (or run `sh start_mac.command`): serves the app on localhost and opens it in the browser.
cd "$(dirname "$0")/web" || exit 1
PORT=8765
( sleep 1; open "http://localhost:$PORT/index.html" ) &
python3 -m http.server "$PORT"
