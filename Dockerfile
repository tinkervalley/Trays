FROM node:24-bookworm-slim AS mac-agent
RUN apt-get update && apt-get install -y --no-install-recommends libarchive-tools
COPY macos/Trays.pkg /Trays.pkg
RUN bsdtar -xOf /Trays.pkg Scripts > /scripts.cpio.gz && \
    bsdtar -xOf /scripts.cpio.gz ./trays-agent > /trays-agent && test -s /trays-agent

FROM node:24-bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
 cups cups-client cups-ipp-utils cups-filters ghostscript printer-driver-brlaser printer-driver-gutenprint \
 printer-driver-splix printer-driver-hpcups printer-driver-postscript-hp avahi-daemon avahi-utils dbus inotify-tools \
 iproute2 procps gawk tini ca-certificates && rm -rf /var/lib/apt/lists/*
COPY root /
RUN chmod +x /root/*.sh && sed -i -e 's/^Listen localhost:631/Port 631/' \
 -e 's/^Browsing .*/Browsing On/' -e 's/^IdleExitTimeout .*/IdleExitTimeout 0/' \
 -e '/^<Location \/>/a Allow @LOCAL' \
 -e '/^<Location \/admin>/a Allow @LOCAL\n AuthType Default\n Require user @SYSTEM' \
 /etc/cups/cupsd.conf && printf '\nServerAlias *\nDefaultPaperSize Letter\n' >> /etc/cups/cupsd.conf
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY public public
COPY macos/Trays.pkg macos/VERSION macos/
COPY --from=mac-agent /trays-agent macos/trays-agent
COPY integrations.js server.js policy.js bootstrap.ps1 sync.ps1 windows-update.ps1 ./
EXPOSE 632 631 5353/udp
ENTRYPOINT ["/usr/bin/tini","--","/root/start.sh"]
