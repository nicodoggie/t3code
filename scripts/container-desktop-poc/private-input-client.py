#!/usr/bin/env python3
"""Environment-local transport for the PoC's private-input broker, not a vault reader."""
import json
import os
import socket
import stat
import struct
import sys


def main():
    path = os.environ['T3CODE_POC_PRIVATE_INPUT_SOCKET']
    metadata = os.lstat(path)
    if not stat.S_ISSOCK(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077:
        raise PermissionError
    request = json.load(sys.stdin)
    if (request.get('jsonrpc') != '2.0' or request.get('id') != 'private-fill'
            or request.get('method') != 'tools/call' or request.get('params', {}).get('name') != 'private_fill'
            or set(request.get('params', {}).get('arguments', {})) != {'grantRef'}
            or not isinstance(request['params']['arguments']['grantRef'], str)):
        raise ValueError
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
        client.settimeout(20)
        client.connect(path)
        _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
        if uid != os.getuid():
            raise PermissionError
        client.sendall(json.dumps(request).encode() + b'\n')
        with client.makefile('rb') as stream:
            response = json.loads(stream.readline(65537))
    print(json.dumps(response))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Exceptions from parsers or transports must not echo their input/output.
        print('Private-input broker unavailable.', file=sys.stderr)
        raise SystemExit(1)
