#!/bin/sh
# Update only the location blocks shipped by Trays. Preserve custom ACLs.
set -eu
conf=${1:-/etc/cups/cupsd.conf}
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
awk '
function flush(   compact) {
    compact = block
    gsub(/[[:space:]]+/, " ", compact)
    if (compact == "<Location /> Allow @LOCAL Order allow,deny </Location> " ||
        compact == "<Location /admin> Allow @LOCAL AuthType Default Require user @SYSTEM Order allow,deny </Location> " ||
        compact == "<Location /admin/conf> AuthType Default Require user @SYSTEM Order allow,deny </Location> ") {
        sub(/<\/Location>/, "  # Trays routed LAN access\n  Allow 10.0.0.0/8\n  Allow 172.16.0.0/12\n  Allow 192.168.0.0/16\n  Allow fc00::/7\n</Location>", block)
    }
    printf "%s", block
    block = ""
}
/^<Location / { in_location = 1 }
in_location {
    block = block $0 "\n"
    if ($0 ~ /^<\/Location>/) { flush(); in_location = 0 }
    next
}
{ print }
END { if (block) printf "%s", block }
' "$conf" > "$tmp"
if ! cmp -s "$conf" "$tmp"; then
    if [ "$conf" = /etc/cups/cupsd.conf ]; then
        cp -n "$conf" /config/cupsd.conf.before-routed-lan
    fi
    cat "$tmp" > "$conf"
fi
