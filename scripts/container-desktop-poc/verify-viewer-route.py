"""Exercise the running PoC's authenticated viewer tunnel, not a new proxy.

Run from the repository root with `uv run --with websockets python
scripts/container-desktop-poc/verify-viewer-route.py`. Test credentials stay in
memory and are revoked afterward. The container and T3 server must be running.
"""

import asyncio
import json
import subprocess

import websockets
from websockets.exceptions import InvalidStatus

CLI = ["docker", "exec", "-u", "cua", "t3-desktop-poc", "node", "/opt/t3/dist/bin.mjs"]
BASE = ["--base-dir", "/home/cua/.t3-desktop-poc"]
TUNNEL = "ws://127.0.0.1:3774/api/preview/tunnel?port=6901"


def cli(*arguments):
    return subprocess.check_output([*CLI, *arguments], text=True)


async def main():
    sessions = []
    results = {}

    def issue(scopes, label):
        arguments = ["auth", "session", "issue", *BASE, "--ttl", "5m", "--label", label, "--json"]
        for scope in scopes:
            arguments.extend(["--scope", scope])
        session = json.loads(cli(*arguments))
        sessions.append(session["sessionId"])
        return session["token"]

    try:
        operator = issue(["terminal:operate"], "Desktop viewer transport proof")
        reader = issue(["orchestration:read"], "Desktop viewer reader proof")
        for name, token in [("unauthenticated", None), ("reader", reader)]:
            headers = {"Authorization": "Bearer " + token} if token else {}
            try:
                async with websockets.connect(TUNNEL, additional_headers=headers, open_timeout=10):
                    raise AssertionError("Unauthorized tunnel was accepted.")
            except InvalidStatus as error:
                results[name] = error.response.status_code
        assert results == {"unauthenticated": 401, "reader": 403}, results

        headers = {"Authorization": "Bearer " + operator}
        async with websockets.connect(TUNNEL, additional_headers=headers, open_timeout=10) as ws:
            await ws.send(b"GET /vnc.html HTTP/1.1\r\nHost: localhost:6901\r\nConnection: close\r\n\r\n")
            data = b""
            async with asyncio.timeout(15):
                while b"noVNC" not in data:
                    chunk = await ws.recv()
                    assert isinstance(chunk, bytes)
                    data += chunk
            assert b"200 OK" in data
            results["containerLocalHttp"] = True

        async with websockets.connect(TUNNEL, additional_headers=headers, open_timeout=10) as ws:
            await ws.send(
                b"GET /websockify HTTP/1.1\r\nHost: localhost:6901\r\nUpgrade: websocket\r\n"
                b"Connection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                b"Sec-WebSocket-Version: 13\r\n\r\n"
            )
            data = b""
            async with asyncio.timeout(15):
                while b"RFB " not in data:
                    chunk = await ws.recv()
                    assert isinstance(chunk, bytes)
                    data += chunk
            assert b"101 Switching Protocols" in data
            results["containerLocalVncWebSocket"] = True
    finally:
        for session_id in sessions:
            cli("auth", "session", "revoke", *BASE, session_id)
        listed = json.loads(cli("auth", "session", "list", *BASE, "--json"))
        assert set(sessions).isdisjoint(session["sessionId"] for session in listed)
        results["testSessionsRevoked"] = True

    print(json.dumps(results))


if __name__ == "__main__":
    asyncio.run(main())
