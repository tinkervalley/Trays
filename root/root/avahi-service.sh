#!/bin/sh
# Keep discovery independent of the print scheduler. Do not exec the child:
# this supervisor must survive its exit to restart it.
set -eu
name=${AVAHI_HOSTNAME:-trays}
case "$name" in
    -*|*-|*[!A-Za-z0-9-]*) name=trays ;;
esac
if [ "${#name}" -gt 63 ]; then name=trays; fi
if [ "$name" != "${AVAHI_HOSTNAME:-trays}" ]; then
    echo "Invalid AVAHI_HOSTNAME. Use one DNS label. Using trays.local." >&2
fi
sed -i "s/^#*host-name=.*/host-name=$name/" /etc/avahi/avahi-daemon.conf
mkdir -p /run/avahi-daemon
chown avahi:avahi /run/avahi-daemon
delay=5
while :; do
    rm -f /run/avahi-daemon/pid /run/avahi-daemon/socket
    echo "Starting Avahi for $name.local."
    started=$(date +%s)
    result=0
    avahi-daemon --no-drop-root --no-chroot --no-proc-title || result=$?
    if [ "$(( $(date +%s) - started ))" -ge 60 ]; then delay=5; fi
    echo "Avahi exited (status $result). AirPrint discovery unavailable. Check the daemon output above. Retrying in ${delay}s." >&2
    sleep "$delay"
    if [ "$delay" -lt 60 ]; then delay=$((delay * 2)); fi
    if [ "$delay" -gt 60 ]; then delay=60; fi
done
