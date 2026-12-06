#!/bin/sh
set -eu

# Explicit opt-in for a dedicated container browser profile; never run on the operator's host.
if [ "$(id -un)" != cua ] || [ ! -x /usr/local/bin/t3-poc-service ]; then
  printf '%s\n' 'Run this as cua inside the disposable T3 Desktop Container.' >&2
  exit 2
fi

appdir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
launcher=t3-private-firefox-preview.desktop
mkdir -p "$appdir"
printf '%s\n' '[Desktop Entry]' 'Type=Application' 'Name=Firefox (T3 private-fill preview)' \
  'Exec=/usr/bin/firefox-esr --marionette %u' 'Terminal=false' \
  'MimeType=text/html;x-scheme-handler/http;x-scheme-handler/https;' > "$appdir/$launcher"
xdg-mime default "$launcher" text/html x-scheme-handler/http x-scheme-handler/https
xdg-settings set default-web-browser "$launcher"
[ "$(xdg-mime query default x-scheme-handler/https)" = "$launcher" ]
printf '%s\n' 'Firefox private-fill preview is the default browser in this container. Start the app login with Firefox closed.'
