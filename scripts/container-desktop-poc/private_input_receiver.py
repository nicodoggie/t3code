"""Owner-issued, destination-bound private fill for the Linux desktop image."""

import json
import os
from pathlib import Path
import secrets
import socket
import socketserver
import stat
import struct
import time
from urllib.parse import urlsplit

SOCKET = Path('/run/user/1000/t3-private-input/broker.sock')
MAX_PENDING = 16


class Refused(Exception):
    pass


def bounded(value, size):
    return isinstance(value, str) and 0 < len(value) <= size and '\x00' not in value


class Broker:
    def __init__(self, resolve_target, clock=time.monotonic):
        self.resolve_target = resolve_target
        self.clock = clock
        self.tickets = {}
        self.grants = {}

    def sweep(self):
        now = self.clock()
        for records in (self.tickets, self.grants):
            for handle, (expiry, *_) in tuple(records.items()):
                if expiry <= now:
                    del records[handle]

    def dispatch(self, operation, args, uid):
        permitted_uid = os.getuid() if operation == 'fill' else 0
        if not isinstance(args, dict) or uid != permitted_uid:
            raise Refused('not_authorized')
        self.sweep()
        if operation == 'prepare' and set(args) == {'target'}:
            if len(self.tickets) >= MAX_PENDING or not isinstance(args['target'], dict):
                raise Refused('not_authorized')
            target = self.resolve_target(args['target'])
            target.check()
            ticket = secrets.token_urlsafe(32)
            self.tickets[ticket] = (self.clock() + 30, target)
            return {'ticket': ticket}
        if operation == 'commit' and set(args) == {'ticket', 'value'}:
            if len(self.grants) >= MAX_PENDING or not bounded(args['ticket'], 64) or not bounded(args['value'], 2048):
                raise Refused('not_authorized')
            record = self.tickets.pop(args['ticket'], None)
            if record is None:
                raise Refused('not_authorized')
            target = record[1]
            if getattr(target, 'field_kind', 'password') == 'totp':
                if not (args['value'].isascii() and args['value'].isdigit() and 6 <= len(args['value']) <= 8):
                    raise Refused('not_authorized')
                ttl = 20
            else:
                ttl = 90
            target.check()
            ref = secrets.token_urlsafe(32)
            self.grants[ref] = (self.clock() + ttl, target, args['value'])
            return {'grantRef': ref, 'expiresInSeconds': ttl}
        if operation == 'fill' and set(args) == {'grantRef'} and bounded(args['grantRef'], 64):
            record = self.grants.pop(args['grantRef'], None)
            if record is None:
                raise Refused('not_authorized')
            _, target, value = record
            target.check()
            reason = target.fill(value)
            return {'status': 'filled', 'reason': reason}
        raise Refused('not_authorized')


def process_identity(pid):
    try:
        start_time = Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()[19]
        return os.readlink(f'/proc/{pid}/exe'), start_time
    except (OSError, IndexError):
        raise Refused('wrong_window') from None


def children(element, limit=200):
    count = element.get_child_count()
    if not 0 <= count <= limit:
        raise Refused('wrong_window')
    for index in range(count):
        node = element.get_child_at_index(index)
        if node is not None:
            yield node


def unique(nodes):
    values = list(nodes)
    if len(values) != 1:
        raise Refused('wrong_window')
    return values[0]


class NativeTarget:
    def __init__(self, target):
        import gi
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi

        if set(target) != {'kind', 'pid', 'executable', 'window', 'field'}:
            raise Refused('not_authorized')
        self.atspi = Atspi
        self.target = target
        pid = target['pid']
        if type(pid) is not int or not 1 <= pid <= 2**31 - 1:
            raise Refused('wrong_window')
        for name in ('executable', 'window', 'field'):
            if not bounded(target[name], 1024):
                raise Refused('wrong_window')
        self.identity = process_identity(pid)
        if self.identity[0] != target['executable']:
            raise Refused('wrong_window')
        Atspi.init()
        self.window, self.field = self.find()

    def find(self):
        pid = self.target['pid']
        if process_identity(pid) != self.identity:
            raise Refused('wrong_window')
        app = unique(app for app in children(self.atspi.get_desktop(0)) if app.get_process_id() == pid)
        window = unique(node for node in children(app) if node.get_name() == self.target['window'])
        pending = [window]
        matches = []
        for _ in range(400):
            if not pending:
                return window, unique(matches)
            node = pending.pop()
            if node.get_name() == self.target['field']:
                matches.append(node)
            pending.extend(children(node))
        raise Refused('wrong_window')

    def check(self):
        window, field = self.find()
        if window != self.window or field != self.field:
            raise Refused('wrong_window')
        state = field.get_state_set()
        atspi = self.atspi
        if (field.get_role() != atspi.Role.PASSWORD_TEXT or not all(
                state.contains(flag) for flag in (atspi.StateType.ENABLED, atspi.StateType.SHOWING, atspi.StateType.EDITABLE))):
            raise Refused('not_writable_password_field')
        iface = field.get_editable_text_iface()
        if iface is None:
            raise Refused('not_writable_password_field')
        return iface

    def fill(self, value):
        if not self.check().set_text_contents(value):
            raise Refused('changed_during_fill')
        # Protected fields may expose only masking characters to AT-SPI.
        return 'write_confirmed'


BROWSER_CHECK = '''
const [origin, path, selector, kind, pinned, expectedUrl, value] = arguments;
if (window !== window.top || location.origin !== origin || location.pathname !== path ||
    (expectedUrl && location.href !== expectedUrl)) return null;
const matches = [...document.querySelectorAll(selector)].filter(el => {
  if (el.tagName !== 'INPUT' || el.disabled || el.readOnly || el.value !== '') return false;
  // Google's authenticator field omits the standard OTP markers.
  const googleTotp = origin === 'https://accounts.google.com' && path === '/v3/signin/challenge/totp' &&
    el.type === 'tel' && el.id === 'totpPin' && el.name === 'totpPin';
  const protectedField = kind === 'password' ? el.type === 'password' :
    el.autocomplete === 'one-time-code' || (el.type === 'tel' && el.inputMode === 'numeric') || googleTotp;
  if (!protectedField || !el.getClientRects().length) return false;
  const style = getComputedStyle(el);
  return style.visibility === 'visible' && Number(style.opacity) > 0;
});
if (matches.length !== 1 || (pinned && matches[0] !== pinned)) return null;
const el = matches[0];
if (value === null) return [el, location.href];
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
setter.call(el, value);
el.dispatchEvent(new Event('input', {bubbles:true}));
el.dispatchEvent(new Event('change', {bubbles:true}));
return window.location.origin === origin && window.location.pathname === path && el.isConnected && el.value === value;
'''


class FirefoxTarget:
    def __init__(self, target, browser):
        if set(target) != {'kind', 'origin', 'path', 'selector', 'fieldKind'}:
            raise Refused('not_authorized')
        if not all(bounded(target[name], 512) for name in ('origin', 'path', 'selector')):
            raise Refused('origin_or_route_mismatch')
        origin = urlsplit(target['origin'])
        if ((origin.scheme != 'https' and not (origin.scheme == 'http' and origin.hostname == '127.0.0.1'))
                or not origin.hostname or origin.username or origin.password or origin.path or origin.query or origin.fragment
                or origin.geturl() != target['origin'] or not target['path'].startswith('/')
                or '?' in target['path'] or '#' in target['path']):
            raise Refused('origin_or_route_mismatch')
        if target['fieldKind'] not in ('password', 'totp'):
            raise Refused('not_writable_password_field')
        self.field_kind = target['fieldKind']
        self.browser = browser
        self.args = [target['origin'], target['path'], target['selector'], self.field_kind]
        handles = browser.window_handles
        if len(handles) > 24:
            raise Refused('wrong_window')
        matches = []
        for handle in handles:
            browser.switch_to_window(handle, focus=False)
            browser.switch_to_frame(None)
            match = self.evaluate(None, None, None)
            if match is not None:
                matches.append((handle, *match))
        self.window, self.field, self.url = unique(matches)

    def evaluate(self, field, url, value):
        return self.browser.execute_script(BROWSER_CHECK, script_args=[*self.args, field, url, value])

    def check(self):
        self.browser.switch_to_window(self.window, focus=False)
        self.browser.switch_to_frame(None)
        if self.evaluate(self.field, self.url, None) is None:
            raise Refused('origin_or_route_mismatch')

    def fill(self, value):
        if self.evaluate(self.field, self.url, value) is not True:
            raise Refused('changed_during_fill')
        return 'value_readback'


class Targets:
    def __init__(self):
        self.firefox = None

    def __call__(self, target):
        if target.get('kind') == 'native':
            return NativeTarget(target)
        if target.get('kind') == 'firefox':
            from marionette_driver.marionette import Marionette
            if self.firefox is not None:
                try:
                    self.firefox.window_handles
                except Exception:
                    self.firefox = None
            if self.firefox is None:
                browser = Marionette(host='127.0.0.1', port=2828, socket_timeout=5)
                browser.start_session(timeout=5)
                self.firefox = browser
            return FirefoxTarget(target, self.firefox)
        raise Refused('not_authorized')


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(3)
        _, uid, _ = struct.unpack('3i', self.connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        mcp = uid == os.getuid()
        ident = 'private-fill' if mcp else 'private-issue'
        try:
            body = self.rfile.readline(8193)
            if len(body) > 8192:
                raise Refused('unexpected_arguments')
            request = json.loads(body)
            if mcp:
                if (request.get('id') != ident or request.get('method') != 'tools/call'
                        or request.get('params', {}).get('name') != 'private_fill'):
                    raise Refused('not_authorized')
                result = self.server.broker.dispatch('fill', request['params']['arguments'], uid)
            else:
                result = self.server.broker.dispatch(request.get('operation'), request.get('arguments'), uid)
        except Refused as error:
            result = {'status': 'refused', 'reason': str(error)}
        except Exception:
            result = {'status': 'refused', 'reason': 'browser_unavailable'}
        if mcp:
            result = {'jsonrpc': '2.0', 'id': ident,
                      'result': {'isError': result['status'] != 'filled', 'structuredContent': result}}
        try:
            self.wfile.write(json.dumps(result).encode() + b'\n')
        except OSError:
            pass


class Server(socketserver.UnixStreamServer):
    def __init__(self):
        self.broker = Broker(Targets())
        super().__init__(str(SOCKET), Handler)

    def service_actions(self):
        self.broker.sweep()

    def handle_error(self, request, client_address):
        pass


def main():
    os.umask(0o077)
    SOCKET.parent.mkdir(mode=0o700, exist_ok=True)
    meta = SOCKET.parent.lstat()
    if not stat.S_ISDIR(meta.st_mode) or meta.st_uid != os.getuid() or meta.st_mode & 0o077:
        raise SystemExit('Unsafe broker directory.')
    try:
        prior = SOCKET.lstat()
    except FileNotFoundError:
        pass
    else:
        if not stat.S_ISSOCK(prior.st_mode) or prior.st_uid != os.getuid():
            raise SystemExit('Unsafe broker socket.')
        with socket.socket(socket.AF_UNIX) as probe:
            try:
                probe.connect(str(SOCKET))
            except ConnectionRefusedError:
                SOCKET.unlink()
            else:
                raise SystemExit('Broker already running.')
    with Server() as server:
        SOCKET.chmod(0o600)
        server.serve_forever(poll_interval=0.5)


if __name__ == '__main__':
    main()
