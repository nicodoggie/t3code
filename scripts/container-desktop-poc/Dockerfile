ARG DESKTOP_BASE=localhost/openmausbot/cua-local-vm:driver-0.37.0-v9
FROM node:26.12.1-bookworm-slim AS node

FROM ${DESKTOP_BASE}

USER root
ENV DEBIAN_FRONTEND=noninteractive
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 xserver-xorg-core xserver-xorg-video-dummy x11vnc mousepad galculator python3-gi python3-venv gir1.2-atspi-2.0 \
    && rm -rf /var/lib/apt/lists/*
RUN /usr/bin/python3 -m venv --system-site-packages /opt/t3/private-input-venv \
    && /opt/t3/private-input-venv/bin/pip install --no-cache-dir marionette_driver==3.7.1

COPY scripts/container-desktop-poc/package.json /opt/t3/package.json
RUN cd /opt/t3 && npm install --omit=dev --no-audit --no-fund
RUN cd /opt/t3 && npm install --omit=dev --no-audit --no-fund undici@8.12.4 zod@4.6.7
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/container-desktop-poc/scripted-agent.mjs scripts/container-desktop-poc/poc-settings.json /opt/t3/
COPY scripts/container-desktop-poc/xorg.conf /etc/X11/t3-poc.conf
COPY scripts/container-desktop-poc/supervisord.conf /etc/supervisor/supervisord.conf
COPY scripts/container-desktop-poc/start-service.sh /usr/local/bin/t3-poc-service
COPY scripts/container-desktop-poc/private-input-client.py /usr/local/bin/t3-private-input-client
COPY scripts/container-desktop-poc/private_input_receiver.py scripts/container-desktop-poc/private_input_issue.py /opt/t3/
RUN chmod 0755 /usr/local/bin/t3-poc-service /usr/local/bin/t3-private-input-client     && mkdir -p /run/user/1000 /home/cua/workspace     && chown -R cua:cua /run/user/1000 /home/cua

ENV HOME=/home/cua USER=cua DISPLAY=:1     XDG_RUNTIME_DIR=/run/user/1000     DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus     XDG_CURRENT_DESKTOP=XFCE XDG_SESSION_TYPE=x11     CUA_DRIVER_RS_TELEMETRY_ENABLED=0 NO_COLOR=1     T3CODE_POC_DESKTOP_DRIVER=/usr/local/libexec/openmausbot/cua-driver     T3CODE_POC_DESKTOP_SOCKET=/run/user/1000/t3-desktop.sock
WORKDIR /home/cua/workspace
CMD ["/usr/bin/supervisord", "-c", "/etc/supervisor/supervisord.conf"]

COPY apps/server/dist /opt/t3/dist
COPY scripts/container-desktop-poc/managed-ready.mjs /opt/t3/managed-ready.mjs
COPY scripts/container-desktop-poc/managed-entrypoint.sh /opt/t3/managed-entrypoint.sh
ENTRYPOINT ["/bin/sh", "/opt/t3/managed-entrypoint.sh"]

LABEL codes.t3.managed-desktop-runtime="1" codes.t3.managed-desktop-groups="1"
