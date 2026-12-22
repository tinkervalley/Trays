#!/bin/bash
set -eu
: "${TRAYS_PASSWORD:?Set a local password}" "${CUPSPASSWORD:?Set a CUPS password}" "${TRAYS_URL:?Set the public URL}"
mkdir -p /data
chown node:node /data
chmod 700 /data
env -u TRAYS_PASSWORD /root/run_cups.sh &
cups=$!
unset CUPSPASSWORD
exec_web() { exec setpriv --reuid=node --regid=node --init-groups --inh-caps=+net_bind_service --ambient-caps=+net_bind_service node server.js; }
exec_web &
web=$!
trap 'kill "$cups" "$web" 2>/dev/null || true' EXIT
trap 'exit 0' TERM INT
wait -n
exit 1
