# Container desktop PoC

An opt-in Linux desktop environment with its own T3 server, XFCE/Xorg, CuaDriver, and a noVNC operator viewer. The server advertises desktop MCP tools only when explicitly enabled or configured. This is a local proof of concept, not a production-ready desktop or credential service.

## Start

Prerequisites: this checkout's installed development dependencies, Docker Compose, and the locally available base image `localhost/openmausbot/cua-local-vm:driver-0.37.0-v9`. The image is a local prerequisite, not a published artifact supplied by this repository.

From the repository root:

```sh
(cd apps/server && node scripts/cli.ts build)
docker compose -p t3-desktop-poc -f scripts/container-desktop-poc/compose.yaml build
docker compose -p t3-desktop-poc -f scripts/container-desktop-poc/compose.yaml up -d
```

The desktop viewer is `http://localhost:6081/vnc.html?autoconnect=true&resize=scale`; the container's T3 server is at `http://localhost:3774`. Both published ports bind to host loopback. Pair/link the environment through the normal T3 workflow. Do not expose the unauthenticated VNC viewer directly to a network.

The named `desktop-home` volume preserves the container user's files, T3 identity, settings, and history across recreation. It does not preserve running processes or unsaved application state. No host home directory or Docker socket is mounted.

Stop without deleting retained state:

```sh
docker compose -p t3-desktop-poc -f scripts/container-desktop-poc/compose.yaml down
```

Do not add `-v` unless deleting the retained environment is intended.

## Authenticated viewer routing

The viewer's address **inside the owning container environment** is `http://localhost:6901/vnc.html?autoconnect=true&resize=scale`, not the host-published port 6081. A remote client's localhost is not the container's localhost.

T3 already has the required authenticated transport: `/api/preview/tunnel`, used by desktop Preview to tunnel environment-local TCP connections. Native verification against the container's actual T3 server carried both noVNC's HTTP page and its inner WebSocket upgrade/RFB greeting through that tunnel. Unauthenticated clients received 401; a client holding only `orchestration:read` received 403. Opening this raw TCP tunnel requires `terminal:operate`. No second proxy or new authentication scheme is needed.

Reproduce this transport check against the running PoC:

```sh
uv run --with websockets python scripts/container-desktop-poc/verify-viewer-route.py
```

The check issues short-lived test sessions inside this isolated environment, keeps their tokens in memory, then revokes them and reads back the session list. It proves the transport, not a complete remote-client UI or VNC keyboard-input flow.

The web/mobile path uses T3's existing server-browser Preview stream instead. Docker's default seccomp profile initially prevented Chromium's namespace sandbox from starting (`need: sandbox`, close code 4503). The Compose configuration now selects `seccomp-chromium.json`: it retains the pinned Moby default policy and adds an allow-rule for `clone` and `unshare`. `setns` remains at its default restriction; no privileged mode, `SYS_ADMIN`, `--no-sandbox`, or host-wide policy change is used.

Disposable-container checks launched the same Chromium build with `chromiumSandbox: true` and verified a rendered fixture, nested renderer PID namespaces, seccomp filtering, no effective capabilities and `NoNewPrivs=1`. After recreation with the profile, the actual T3 server-browser stream rendered noVNC. Mouse input accepted the editor's recovery dialog; keyboard input created a fresh document and typed a public proof string independently read back through linked CuaDriver. Environment identity, the home volume, settings and the original saved proof file survived recreation. This qualifies the server-side stream/input path, not a physical mobile client or a new desktop-specific UI.

### Seccomp provenance and maintenance

`seccomp-chromium.json` is derived from [Moby profiles/seccomp v0.3.0](https://github.com/moby/profiles/blob/4b8214fc4971e06172938a1f1554ccff6647ee80/seccomp/default.json), commit `4b8214fc4971e06172938a1f1554ccff6647ee80`, matching the module used by the tested Docker 29.10.0 engine. Its Apache-2.0 licence is retained in `seccomp-profile.LICENSE`. The added rule is marked in the profile; all original rules and capability conditions are retained. Review the pinned baseline when upgrading Docker rather than silently freezing an old default policy.

Compose resolves the profile beside this Compose file. Security options take effect when the container is recreated, not during an image build. Preserve the home volume when applying an update:

```sh
docker compose -p t3-desktop-poc -f scripts/container-desktop-poc/compose.yaml up -d --no-build --force-recreate desktop
```

The extra namespace syscalls intentionally relax that part of Docker's filter so Chromium can establish its own renderer sandbox. This is not proof of complete container/browser hardening; the desktop and its local privileged processes remain trusted. Host restrictions such as AppArmor or globally disabled unprivileged user namespaces can still prevent startup on another machine. Diagnose those separately rather than disabling the browser sandbox automatically.

## Desktop and private-input tools

- `desktop_describe` discovers CuaDriver's actual tool schemas.
- `desktop_call` invokes those tools in this or a linked environment.
- `desktop_screenshot` returns a PNG, including across a peer link.
- `desktop_private_fill` accepts only an opaque `grantRef`. T3 checks caller permissions before contacting the configured broker; the broker separately checks the destination grant. No credential value is accepted or returned by this tool.

The private-input client and socket are configured in `start-service.sh`. A broker is not started automatically. Without a broker or valid grant, private fill fails closed. The experimental control endpoint and broker must remain private to the environment.

`scripted-agent.mjs` is a deterministic ACP fixture, not an AI model. Its provider executes explicitly supplied desktop steps to exercise scheduled runs without model credentials.

## Dummy-only private-input fixture

`private-input-broker.py` retains the browser-backed fixture used to prove private delivery and destination grants. It cannot read a real vault or issue a Google grant. Its only source is a backend-generated random dummy value, and its issuer only accepts loopback fixture origins.

To run it in the already started container:

1. Close only the container's existing test Firefox, then launch Firefox with `--marionette --new-window about:blank`. Keep the automation listener container-loopback-only; do not publish port 2828.
2. Install the optional test dependency and copy the fixture:

   ```sh
   docker exec t3-desktop-poc /opt/venv/bin/python3 -m pip install --no-cache-dir marionette_driver==3.7.1
   docker cp scripts/container-desktop-poc/private-input-broker.py t3-desktop-poc:/opt/t3/private-input-broker.py
   docker exec -u cua t3-desktop-poc /opt/venv/bin/python3 -u /opt/t3/private-input-broker.py
   ```

3. The fixture runs its browser checks and prints an operator-issued one-use grant reference. A permitted agent can pass that reference to `desktop_private_fill`; it never receives the generated value. The grant expires, and the fixture shuts down after five minutes. It does not submit a login form.
4. After testing, stop the fixture if still running and close the test Firefox. Reopen Firefox without `--marionette` and verify the temporary ports 2828/8765 and broker socket are gone.

The fixture includes dummy-only audit assertions and value-retention instrumentation; these are not production credential-storage patterns. Firefox reported reduced OS security protection under the original Docker policy; its security has not been requalified under the updated profile. Full browser hardening, real vault integration, a trusted grant-issuance UI, first-class remote desktop UI wiring, and human/agent control ownership remain outside this PoC. The authenticated viewer transport and sandboxed server-browser input path are verified separately above.

## Verification scope

Focused tests cover driver transport, private-fill receipt normalization, caller gating before broker I/O, and screenshot forwarding. Native exercises also verified a scheduled GUI save, persisted state after container recreation, and private fill through actual OAuth/peer-link calls. Restricted calls did not reach the broker; an authorized caller still needed a valid destination grant.

Model-eval cases cover grant-only use and no bypass after denial. Their dry run passed, but live inference was blocked by missing CLIProxyAPI provider configuration. Do not report that as a model-eval pass.
