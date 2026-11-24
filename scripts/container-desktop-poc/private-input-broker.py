"""Dummy-only, isolated private-input spike. Not a production credential broker."""
import dataclasses
import hashlib
import http.server
import json
import logging
import os
from pathlib import Path
import secrets
import signal
import socketserver
import threading
import time
from urllib.parse import urlsplit

logging.disable(logging.CRITICAL)
ORIGIN = 'http://127.0.0.1:8765'
PATH = '/private-input'
SOCKET = '/run/user/1000/t3-private-input-proof.sock'
HTML = b'''<!doctype html><html><head><meta charset="utf-8"><title>Private input: dummy-only proof</title><style>body{background:#101820;color:#e6edf3;font:20px system-ui;max-width:780px;margin:70px auto;padding:25px}h1{color:#80d8bd}input{display:block;font:24px monospace;background:#243340;color:white;border:2px solid #80d8bd;padding:15px;width:90%;margin:15px 0}p{line-height:1.6}small{color:#b4c2cc}</style></head><body><h1>Private input: dummy-only proof</h1><p>The agent receives a one-use permission handle, never the dummy value.</p><form autocomplete="off" onsubmit="return false"><label for="password">Password field (dummy data only)</label><input id="password" type="password" autocomplete="new-password"><input id="plain" type="text" placeholder="Must be refused: ordinary text field"><input id="hidden" type="password" style="display:none"><input id="disabled" type="password" disabled></form><p>No clipboard. No password in agent arguments. No form submission.</p><small>Local fixture, not Google. This does not test a real vault or account login.</small></body></html>'''

# Both origin/route checks and the write occur in the same synchronous browser task.
CHECK = '''
const [origin, path, selector, mode, secret] = arguments;
if (window !== window.top || location.origin !== origin || location.pathname !== path)
  return {status:'refused',reason:'origin_or_route_mismatch'};
const el = document.querySelector(selector);
if (!el || el.tagName !== 'INPUT' || el.type !== 'password' || el.disabled || el.readOnly)
  return {status:'refused',reason:'not_writable_password_field'};
const bounds = el.getBoundingClientRect(), style = getComputedStyle(el);
if (!bounds.width || !bounds.height || style.visibility !== 'visible' || Number(style.opacity) === 0)
  return {status:'refused',reason:'hidden_field'};
if (mode === 'preflight') return {status:'ready'};
if (mode === 'clear') { el.value = ''; return {status:'cleared'}; }
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
setter.call(el, secret);
el.dispatchEvent(new Event('input', {bubbles:true}));
el.dispatchEvent(new Event('change', {bubbles:true}));
const confirmed = el.isConnected && el.type === 'password' && el.value === secret;
return {status:confirmed ? 'filled' : 'refused',reason:confirmed ? 'value_readback' : 'changed_during_fill'};
'''

@dataclasses.dataclass(repr=False)
class Grant:
    window: str
    origin: str
    path: str
    selector: str
    expires: float
    allowed: bool


class Broker:
    def __init__(self, browser):
        self.browser = browser
        self.grants = {}
        self.spent = set()
        self.revoked = set()
        self.source_reads = 0
        self.audit = []
        self._dummy_samples = []  # Dummy-only test instrumentation, never real vault data.
        self.lock = threading.Lock()

    def issue_dummy(self, *, origin=ORIGIN, path=PATH, selector='#password', ttl=60, allowed=True):
        # Issuance is operator-side only, absent from the MCP surface.
        host = urlsplit(origin)
        if host.scheme != 'http' or host.hostname not in ('127.0.0.1', 'localhost'):
            raise ValueError('This dummy issuer supports loopback fixtures only.')
        ref = 'dummy-grant:' + secrets.token_hex(24)
        self.grants[ref] = Grant(self.browser.current_window_handle, origin, path, selector, time.monotonic() + ttl, allowed)
        return ref

    def fill(self, arguments):
        with self.lock:
            result = self._fill(arguments)
            self.audit.append({'operation':'private_fill', **result})
            return result

    def _fill(self, arguments):
        if not isinstance(arguments, dict) or set(arguments) != {'grantRef'} or not isinstance(arguments['grantRef'], str):
            return {'status':'refused','reason':'unexpected_arguments'}
        ref = arguments['grantRef']
        if ref in self.spent:
            return {'status':'refused','reason':'already_used'}
        if ref in self.revoked:
            return {'status':'refused','reason':'revoked'}
        grant = self.grants.pop(ref, None)
        if grant is None or not grant.allowed:
            return {'status':'refused','reason':'not_authorized'}
        self.spent.add(ref)  # Also consumes a grant on target/browser failure: no blind retry.
        if time.monotonic() >= grant.expires:
            return {'status':'refused','reason':'expired'}
        try:
            if self.browser.current_window_handle != grant.window:
                return {'status':'refused','reason':'wrong_window'}
            self.browser.switch_to_frame(None)
            preflight = self.browser.execute_script(CHECK, script_args=[grant.origin, grant.path, grant.selector, 'preflight', None])
            if preflight['status'] != 'ready':
                return preflight
            self.source_reads += 1
            value = 'DUMMY_ONLY_' + secrets.token_urlsafe(36)
            self._dummy_samples.append(value)
            try:
                return self.browser.execute_script(CHECK, script_args=[grant.origin, grant.path, grant.selector, 'fill', value])
            finally:
                del value
        except Exception:
            # Driver exceptions can contain script arguments. Never relay their messages.
            return {'status':'refused','reason':'browser_unavailable'}

    def revoke(self, ref):
        self.grants.pop(ref, None)
        self.revoked.add(ref)

    def clear_fixture(self):
        self.browser.execute_script("if (location.origin === arguments[0]) { const x=document.querySelector('#password'); if (x) x.value=''; }", script_args=[ORIGIN])

    def field_empty(self):
        return self.browser.execute_script("return document.querySelector('#password').value === '';")

    def rpc(self, request):
        method, params = request.get('method'), request.get('params', {})
        if method == 'initialize':
            result = {'protocolVersion':'2025-03-26','capabilities':{'tools':{}},'serverInfo':{'name':'dummy-private-input-spike','version':'1'}}
        elif method == 'tools/list':
            result = {'tools':[{'name':'private_fill','description':'Fill the exact password field authorized by an operator-issued, expiring one-use dummy grant. Never accepts or returns the dummy value.','inputSchema':{'type':'object','properties':{'grantRef':{'type':'string'}},'required':['grantRef'],'additionalProperties':False}}]}
        elif method == 'tools/call' and params.get('name') == 'private_fill':
            receipt = self.fill(params.get('arguments'))
            result = {'content':[{'type':'text','text':json.dumps(receipt)}],'structuredContent':receipt,'isError':receipt['status'] != 'filled'}
        else:
            return {'jsonrpc':'2.0','id':request.get('id'),'error':{'code':-32601,'message':'Unsupported operation'}}
        return {'jsonrpc':'2.0','id':request.get('id'),'result':result}


class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200 if self.path in (PATH, '/other') else 404)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(HTML)
    def log_message(self, *args):
        pass


class Rpc(socketserver.StreamRequestHandler):
    def handle(self):
        try:
            request = json.loads(self.rfile.readline(8193))
            response = self.server.broker.rpc(request)
            wire = json.dumps(request) + json.dumps(response)
            assert not any(value in wire for value in self.server.broker._dummy_samples)
        except Exception:
            response = {'jsonrpc':'2.0','id':None,'error':{'code':-32600,'message':'Invalid request'}}
        self.wfile.write(json.dumps(response).encode() + b'\n')


def live_tests(broker):
    b = broker
    results = []
    def case(name, request, reason, reads=0):
        b.clear_fixture()
        before = b.source_reads
        result = b.fill(request)
        assert result == {'status':'refused','reason':reason}, name
        assert b.field_empty(), name + ': field changed'
        assert b.source_reads - before == reads, name + ': unexpected source access'
        results.append(name)
    case('missing_permission', {'grantRef':'not-issued'}, 'not_authorized')
    case('explicit_denial', {'grantRef':b.issue_dummy(allowed=False)}, 'not_authorized')
    case('expired_grant', {'grantRef':b.issue_dummy(ttl=-1)}, 'expired')
    ref = b.issue_dummy(); b.revoke(ref)
    case('revoked_grant', {'grantRef':ref}, 'revoked')
    case('extra_value_argument', {'grantRef':b.issue_dummy(), 'value':'untrusted'}, 'unexpected_arguments')
    case('wrong_origin', {'grantRef':b.issue_dummy(origin='http://localhost:8765')}, 'origin_or_route_mismatch')
    case('wrong_route', {'grantRef':b.issue_dummy(path='/other')}, 'origin_or_route_mismatch')
    case('ordinary_text_field', {'grantRef':b.issue_dummy(selector='#plain')}, 'not_writable_password_field')
    case('missing_field', {'grantRef':b.issue_dummy(selector='#missing')}, 'not_writable_password_field')
    case('disabled_field', {'grantRef':b.issue_dummy(selector='#disabled')}, 'not_writable_password_field')
    case('hidden_password_field', {'grantRef':b.issue_dummy(selector='#hidden')}, 'hidden_field')
    ref = b.issue_dummy()
    assert b.fill({'grantRef':ref})['status'] == 'filled', 'approved fill'
    assert not b.field_empty(), 'approved fill empty'
    results.append('approved_fill_with_readback')
    case('replayed_grant', {'grantRef':ref}, 'already_used')
    # Deliberately navigate the actual browser away after granting, before delivery.
    ref = b.issue_dummy()
    b.browser.navigate('http://localhost:8765' + PATH)
    case('navigation_after_grant', {'grantRef':ref}, 'origin_or_route_mismatch')
    b.browser.navigate(ORIGIN + PATH)
    ref = b.issue_dummy()
    old = b.grants[ref]
    b.grants[ref] = dataclasses.replace(old, window='not-the-selected-window')
    case('wrong_browser_window', {'grantRef':ref}, 'wrong_window')
    audit = json.dumps(b.audit)
    assert not any(value in audit for value in b._dummy_samples), 'audit leaked dummy'
    results.append('audit_contains_no_dummy_value')
    return results


def main():
    from marionette_driver.marionette import Marionette
    browser = Marionette(host='127.0.0.1', port=2828, socket_timeout=15)
    browser.start_session(timeout=15)
    fixture_server = http.server.ThreadingHTTPServer(('127.0.0.1',8765), Fixture)
    threading.Thread(target=fixture_server.serve_forever, daemon=True).start()
    browser.navigate(ORIGIN + PATH)
    broker = Broker(browser)
    tests = live_tests(broker)
    path = Path(SOCKET)
    if path.exists():
        raise RuntimeError('An existing socket must not be reused.')
    old_mask = os.umask(0o077)
    server = socketserver.UnixStreamServer(SOCKET, Rpc)
    path.chmod(0o600)
    os.umask(old_mask)
    server.broker = broker
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    ref = broker.issue_dummy(ttl=240)
    print(json.dumps({'ready':True,'pid':os.getpid(),'socket':SOCKET,'grantRef':ref,'origin':ORIGIN,'testsPassed':tests,'testCount':len(tests),'socketMode':oct(path.stat().st_mode & 0o777),'sourceReads':broker.source_reads,'brokerCalls':len(broker.audit)}), flush=True)
    try:
        stop.wait(300)
    finally:
        server.shutdown()
        try:
            broker.clear_fixture()
            if browser.get_url().startswith(ORIGIN + '/'):
                browser.navigate('about:blank')
        finally:
            broker.grants.clear()
            broker._dummy_samples.clear()
            browser.delete_session()
            server.server_close()
            path.unlink(missing_ok=True)
            fixture_server.shutdown()
        print(json.dumps({'stopped':True,'fixtureCleared':True,'sourceReads':broker.source_reads,'brokerCalls':len(broker.audit)}), flush=True)

if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'failed':True,'errorType':type(error).__name__}), flush=True)
        raise SystemExit(1)
