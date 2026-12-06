#!/usr/bin/env python3
"""Issue a one-use grant from the Docker owner; no vault unlock material enters the container."""

import argparse
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
from urllib.parse import urlsplit

SOCKET = '/run/user/1000/t3-private-input/broker.sock'


class Refusal(Exception):
    pass


def relay():
    if os.getuid() != 0:
        raise Refusal('The operator relay requires the container owner.')
    body = sys.stdin.buffer.readline(8193)
    if len(body) > 8192:
        raise Refusal('Request too large.')
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(20)
        conn.connect(SOCKET)
        conn.sendall(body)
        with conn.makefile('rb') as response:
            result = json.loads(response.readline(2049))
    if 'ticket' in result or 'grantRef' in result:
        print(json.dumps(result))
    else:
        print('{"status":"refused"}')


def run(args, message, *, data=None, env=None):
    result = subprocess.run(args, input=data, capture_output=True, env=env, timeout=24, check=False)
    if result.returncode:
        raise Refusal(message)
    return result.stdout


def docker_container(name):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]*', name):
        raise Refusal('Invalid container name.')
    template = '{{.Id}} {{.State.Running}} {{index .Config.Labels "codes.t3.managed-desktop-runtime"}}'
    result = run(['docker', 'inspect', '--type', 'container', '--format', template, name],
                 'Container not available.').decode().strip().split()
    if len(result) != 3 or not re.fullmatch(r'[a-f0-9]{64}', result[0]) or result[1:] != ['true', '1']:
        raise Refusal('Target is not a running T3 Desktop Container.')
    return result[0]


def operator(container, operation, arguments):
    data = json.dumps({'operation': operation, 'arguments': arguments}, ensure_ascii=False).encode() + b'\n'
    if len(data) > 8192:
        raise Refusal('Request too large.')
    args = ['docker', 'exec', '-i', '--user', '0', container, '/usr/bin/python3',
            '/opt/t3/private_input_issue.py', '--relay']
    response = run(args, 'Private fill receiver unavailable. Use the new desktop image.', data=data)
    result = json.loads(response)
    if result.get('status') == 'refused':
        raise Refusal('Destination or grant was refused. Recheck the exact, empty password field.')
    return result


def bitwarden_environment():
    uid = os.getuid()
    file = Path(os.environ.get('XDG_RUNTIME_DIR', f'/run/user/{uid}')) / 'bw-session'
    with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if info.st_uid != uid or not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600:
            raise Refusal('Bitwarden session file must be a user-owned 0600 regular file.')
        session = stream.read(4097).decode().strip()
    if not session or len(session) > 4096 or not session.isascii() or any(ch.isspace() for ch in session):
        raise Refusal('Bitwarden session unavailable; unlock it outside this tool.')
    return {**os.environ, 'BW_SESSION': session}


def authorized_uri(uris, origin, path):
    actual = urlsplit(origin)
    if (actual.scheme != 'https' or not actual.hostname or actual.username or actual.password
            or actual.path or actual.query or actual.fragment):
        return False
    for entry in uris:
        uri = entry.get('uri')
        if not isinstance(uri, str):
            continue
        try:
            saved = urlsplit(uri)
            if (saved.scheme != 'https' or saved.hostname != actual.hostname
                    or saved.username or saved.password or (saved.port or 443) != (actual.port or 443)):
                continue
        except ValueError:
            continue
        mode = entry.get('match')
        if mode in (0, 1, None) or (mode == 3 and uri == origin + path):
            return True
    return False


def resolve_item(args, target):
    env = bitwarden_environment()
    stored = run(['bw', 'get', 'item', args.item], 'Bitwarden did not return the requested item.', env=env)
    record = json.loads(stored)
    login = record.get('login') or {}
    if record.get('id', '').lower() != args.item.lower():
        raise Refusal('Bitwarden did not return the exact item.')
    if args.username is not None and login.get('username') != args.username:
        raise Refusal('Bitwarden username did not match.')
    if target['kind'] == 'firefox':
        if not args.username or not authorized_uri(login.get('uris') or [], args.origin, args.path):
            raise Refusal('The Bitwarden item and username must match the exact HTTPS destination.')
        if args.totp:
            code = run(['bw', 'get', 'totp', args.item], 'Bitwarden did not return a code.', env=env)
            return code.decode().strip()
    password = login.get('password')
    if not isinstance(password, str) or not password:
        raise Refusal('The exact Bitwarden item has no password.')
    return password


def validate_target(args):
    if args.kind == 'native':
        if args.totp:
            raise Refusal('Native grants accept protected password fields only.')
        return {'kind': 'native', 'pid': args.pid, 'executable': args.executable,
                'window': args.window, 'field': args.field}
    return {'kind': 'firefox', 'origin': args.origin, 'path': args.path,
            'selector': args.selector, 'fieldKind': 'totp' if args.totp else 'password'}


def parse(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('container')
    parser.add_argument('--item', required=True, help='Exact Bitwarden login item UUID.')
    parser.add_argument('--username', help='Exact login username (required for Firefox).')
    parser.add_argument('--totp', action='store_true', help='Issue a fresh authenticator code, not a password.')
    kinds = parser.add_subparsers(dest='kind', required=True)
    firefox = kinds.add_parser('firefox')
    firefox.add_argument('--origin', required=True)
    firefox.add_argument('--path', required=True)
    firefox.add_argument('--selector', required=True)
    native = kinds.add_parser('native')
    native.add_argument('--pid', type=int, required=True)
    native.add_argument('--executable', required=True)
    native.add_argument('--window', required=True)
    native.add_argument('--field', required=True)
    return parser.parse_args(argv)


def main():
    if sys.argv[1:] == ['--relay']:
        relay()
        return
    args = parse(sys.argv[1:])
    if not re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', args.item):
        raise Refusal('Use an exact Bitwarden login item UUID.')
    target = validate_target(args)
    container = docker_container(args.container)
    ticket = operator(container, 'prepare', {'target': target})['ticket']
    value = resolve_item(args, target)
    grant = operator(container, 'commit', {'ticket': ticket, 'value': value})
    print(json.dumps({'grantRef': grant['grantRef'], 'expiresInSeconds': grant['expiresInSeconds']}))


if __name__ == '__main__':
    try:
        main()
    except Refusal as error:
        raise SystemExit(str(error)) from None
    except Exception:
        raise SystemExit('Private grant could not be issued. No credential or external error was printed.') from None
