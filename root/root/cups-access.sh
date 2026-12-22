#!/bin/sh
# Open stock Trays CUPS locations to all source addresses, including on upgrade.
# Leave customized blocks and the CUPS operation policies intact.
set -eu
conf=${1:-/etc/cups/cupsd.conf}
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
# Apply the default before CUPS parses any Location or Policy blocks.
# Respect explicit administrator choices in a persisted configuration.
if grep -Eiq '^[[:space:]]*DefaultEncryption[[:space:]]+' "$conf"; then
    add_default=0
else
    add_default=1
fi
awk -v add_default="$add_default" '
BEGIN { if (add_default) print "DefaultEncryption IfRequested" }
function flush(   compact) {
    compact = block
    gsub(/[[:space:]]+/, " ", compact)
    sub(/# Trays routed LAN access Allow 10.0.0.0\/8 Allow 172.16.0.0\/12 Allow 192.168.0.0\/16 Allow \[?fc00::\]?\/7 /, "", compact)
    if (compact == "<Location /> Allow @LOCAL Order allow,deny </Location> ")
        block = "<Location />\n  Order allow,deny\n  Allow All\n</Location>\n"
    if (compact == "<Location /admin> Allow @LOCAL AuthType Default Require user @SYSTEM Order allow,deny </Location> ")
        block = "<Location /admin>\n  Order allow,deny\n  Allow All\n</Location>\n"
    if (compact == "<Location /admin/conf> AuthType Default Require user @SYSTEM Order allow,deny </Location> ")
        block = "<Location /admin/conf>\n  AuthType Default\n  Require user @SYSTEM\n  Order allow,deny\n  Allow All\n</Location>\n"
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
        cp -n "$conf" /config/cupsd.conf.before-open-access
    fi
    cat "$tmp" > "$conf"
fi
