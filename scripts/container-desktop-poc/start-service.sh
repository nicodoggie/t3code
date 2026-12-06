#!/bin/sh
set -eu

# The image's desktop and driver need the same X server and accessibility bus.
timeout 45 sh -c 'until xset q >/dev/null 2>&1; do sleep 1; done'
case "$1" in
  desktop)
    mkdir -p "$HOME/workspace" "$HOME/.config" "$HOME/.cache"
    exec startxfce4
    ;;
  vnc)
    exec x11vnc -display :1 -forever -shared -localhost -rfbport 5901 -nopw -noxdamage -noshm
    ;;
  driver)
    exec "$T3CODE_POC_DESKTOP_DRIVER" serve --socket "$T3CODE_POC_DESKTOP_SOCKET" --permission-mode standard --cursor-reduced-motion on
    ;;
  private-input)
    exec /opt/t3/private-input-venv/bin/python3 /opt/t3/private_input_receiver.py
    ;;
  t3)
    export T3CODE_DESKTOP_VIEWER_URL="${T3CODE_DESKTOP_VIEWER_URL:-http://localhost:6901/vnc.html?autoconnect=true&resize=scale}"
    export T3CODE_POC_PRIVATE_INPUT_CLIENT=/usr/local/bin/t3-private-input-client
    export T3CODE_POC_PRIVATE_INPUT_SOCKET=/run/user/1000/t3-private-input/broker.sock
    mkdir -p "$HOME/.t3-desktop-poc/userdata"
    if [ ! -f "$HOME/.t3-desktop-poc/userdata/settings.json" ]; then
      cp /opt/t3/poc-settings.json "$HOME/.t3-desktop-poc/userdata/settings.json"
    fi
    exec node /opt/t3/dist/bin.mjs serve --base-dir "$HOME/.t3-desktop-poc" --host 0.0.0.0 --port 3773 --no-browser
    ;;
  *) printf 'Unknown service: %s\n' "$1" >&2; exit 2 ;;
esac
