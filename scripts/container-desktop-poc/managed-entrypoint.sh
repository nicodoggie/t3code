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
# Supervisor resets supplementary groups when launching the desktop user.
if [ -n "${T3CODE_MANAGED_SUPPLEMENTARY_GROUPS:-}" ]; then
  case "$T3CODE_MANAGED_SUPPLEMENTARY_GROUPS" in *[!0-9,]*) exit 1 ;; esac
  for gid in $(printf '%s' "$T3CODE_MANAGED_SUPPLEMENTARY_GROUPS" | tr , ' '); do
    [ "$gid" -gt 0 ] || exit 1
    group=$(getent group "$gid" | cut -d: -f1)
    if [ -z "$group" ]; then
      group="t3-device-$gid"
      groupadd --gid "$gid" "$group"
    fi
    usermod --append --groups "$group" cua
  done
fi
exec "$@"
