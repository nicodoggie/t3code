#!/bin/sh
set -eu
if [ -n "${T3CODE_MANAGED_ENVIRONMENT_ID:-}" ]; then
  mkdir -p /home/cua/.t3-desktop-poc/userdata
  identity=/home/cua/.t3-desktop-poc/userdata/environment-id
  if [ ! -e "$identity" ]; then
    printf '%s' "$T3CODE_MANAGED_ENVIRONMENT_ID" > "$identity"
    chown -R cua:cua /home/cua/.t3-desktop-poc
  fi
fi
exec "$@"
