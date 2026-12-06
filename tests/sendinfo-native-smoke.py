"""Real isolated TLS receiver tests. Never uses the user's receiver data or startup entry.

Requires cryptography, psutil and (with --ui) Playwright. Build with npm run build:sendinfo.
"""
import argparse
import base64
import ctypes
import hashlib
import http.client
import json
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / '.tmp' / 'sendinfo-test-deps'))
import psutil
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec


class Receiver:
    def __init__(self, exe, directory):
        self.exe, self.directory = exe, directory
        self.process = None

    def start(self, saved=False):
        network_args = [] if saved else ['--bind', '127.0.0.1', '--port', '0']
        self.process = subprocess.Popen([str(self.exe), '--serve', *network_args, '--data-dir', str(self.directory)], creationflags=subprocess.CREATE_NO_WINDOW)
        for _ in range(100):
            if (self.directory / 'control.dpapi').exists(): break
            if self.process.poll() is not None: raise RuntimeError((self.directory / 'last-error.txt').read_text(encoding='utf-8'))
            time.sleep(.05)
        url = subprocess.check_output([str(self.exe), '--control-url', '--data-dir', str(self.directory)], text=True, timeout=20).strip()
        parts = urlsplit(url)
        self.admin_port, self.secret, self.url = parts.port, parts.fragment, url
        self.info = self.admin('status')
        self.port = self.info['port']
        return self

    def admin(self, path, body=None, expected=200, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.admin_port, timeout=10)
        req_headers = {'Authorization': 'Bearer ' + self.secret, 'Content-Type': 'application/json'}
        req_headers.update(headers or {})
        conn.request('GET' if body is None else 'POST', '/api/' + path, None if body is None else json.dumps(body), req_headers)
        response = conn.getresponse(); data = response.read(); conn.close()
        assert response.status == expected, (path, response.status, data[:400])
        return json.loads(data) if data else None

    def request(self, path, body=None, expected=200, auth=True, method='POST', stream=None, fingerprint=None):
        conn = http.client.HTTPSConnection('127.0.0.1', self.port, timeout=30, context=ssl._create_unverified_context())
        conn.connect()
        actual = hashlib.sha256(conn.sock.getpeercert(binary_form=True)).hexdigest()
        assert actual == (fingerprint or self.info['deviceId']), 'TLS certificate pin mismatch'
        headers = {'Content-Type': 'application/octet-stream' if stream is not None else 'application/json'}
        if auth:
            headers.update({'X-SendInfo-Device': self.phone, 'Authorization': 'Bearer ' + self.access})
        conn.request(method, path, stream if stream is not None else json.dumps(body or {}), headers, encode_chunked=stream is not None)
        response = conn.getresponse(); data = response.read(); conn.close()
        assert response.status == expected, (path, response.status, data[:400])
        return json.loads(data)

    def pair(self, key=None, *, name='Smoke 手机 <script>', invitation=None):
        if invitation is None:
            invitation = json.loads(self.admin('invite', {'endpoint': f'https://127.0.0.1:{self.port}'})['invitation'])
        if key is None:
            key = ec.generate_private_key(ec.SECP256R1())
        public = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.phone = hashlib.sha256(public).hexdigest()
        request_id = str(uuid.uuid4())
        signed = f"sendinfo-pair-v1\n{request_id}\n{invitation['deviceId']}\n{invitation['token']}".encode()
        body = {'version': 1, 'requestId': request_id, 'deviceId': self.phone, 'name': name, 'publicKey': base64.b64encode(public).decode(), 'token': invitation['token'], 'signature': base64.b64encode(key.sign(signed, ec.ECDSA(hashes.SHA256()))).decode()}
        bad = dict(body, signature=base64.b64encode(b'invalid').decode())
        self.request('/v1/pair', bad, expected=400, auth=False)
        assert self.request('/v1/pair', body, auth=False)['status'] == 'pending'
        pending = self.admin('status')['pending']; assert pending['deviceId'] == self.phone
        self.admin('approve', {'requestId': request_id, 'accept': True})
        self.admin('approve', {'requestId': request_id, 'accept': True})
        self.admin('approve', {'requestId': request_id, 'accept': False}, expected=409)
        result = self.request('/v1/pair/status', {'requestId': request_id, 'deviceId': self.phone, 'token': invitation['token']}, auth=False)
        self.access = result['accessToken']
        assert result['status'] == 'paired'
        self.request('/v1/pair/status', {'requestId': str(uuid.uuid4()), 'deviceId': self.phone, 'token': invitation['token']}, auth=False, expected=403)
        return key

    def message(self, kind='text', **overrides):
        now = int(time.time() * 1000)
        return dict({'version': 1, 'id': str(uuid.uuid4()), 'sourceDeviceId': self.phone, 'targetDeviceId': self.info['deviceId'], 'kind': kind, 'createdAt': now, 'expiresAt': now + 600000, 'title': '集成测试', 'body': 'only-test-data <script>alert(1)</script>'}, **overrides)

    def stop(self):
        if self.process and self.process.poll() is None:
            try: self.admin('stop', {})
            finally:
                try: self.process.wait(timeout=5)
                except subprocess.TimeoutExpired: self.process.kill(); self.process.wait()


def check_startup_error(exe):
    with tempfile.TemporaryDirectory(prefix='dtkit-sendinfo-port-') as tmp, socket.socket() as held:
        held.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        held.bind(('127.0.0.1', 0))
        held.listen()
        result = subprocess.run(
            [str(exe), '--open', '--data-dir', tmp, '--bind', '127.0.0.1',
             '--port', str(held.getsockname()[1])],
            capture_output=True, text=True, encoding='utf-8', timeout=20,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        assert result.returncode != 0
        diagnostic = (Path(tmp) / 'last-error.txt').read_text(encoding='utf-8')
        assert '无法监听接收端口' in diagnostic, diagnostic
        assert diagnostic in result.stderr, (diagnostic, result.stderr)


def run(exe, ui):
    check_startup_error(exe)
    artifacts = ROOT / 'tests' / 'artifacts' / 'sendinfo'
    artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='dtkit-sendinfo-') as tmp:
        receiver = Receiver(exe, Path(tmp))
        try:
            receiver.start()
            native = psutil.Process(receiver.process.pid)
            assert not native.children(), 'Headless receiver must not start a WebView or DtKit'
            idle = native.memory_info()
            # Local control never accepts missing credentials, foreign origin, or rebinding Host.
            receiver.admin('status', expected=401, headers={'Authorization': 'Bearer wrong'})
            receiver.admin('status', expected=403, headers={'Origin': 'https://example.invalid'})
            receiver.admin('status', expected=403, headers={'Host': 'example.invalid'})
            receiver.pair()
            assert receiver.request('/v1/status', {'deviceId': receiver.phone})['paired']
            receiver.request('/v1/status', {'deviceId': receiver.phone}, expected=401, auth=False)
            msg = receiver.message()
            assert receiver.request('/v1/messages', msg)['status'] == 'delivered'
            assert receiver.request('/v1/messages', msg)['status'] == 'delivered'
            receiver.request('/v1/messages', dict(msg, body='different'), expected=400)
            receiver.request('/v1/messages', receiver.message(expiresAt=1), expected=400)
            receiver.request('/v1/messages', receiver.message(targetDeviceId='0' * 64), expected=400)
            assert len([r for r in receiver.admin('status')['records'] if r['id'] == msg['id']]) == 1
            # 128 MiB upload: generator and receiver both stream, with an unknown initial size.
            file_msg = receiver.message('file', fileName='../../同名文件.txt', mimeType='application/octet-stream', size=-1, body='')
            assert receiver.request('/v1/messages', file_msg)['status'] == 'ready'
            checksum = hashlib.sha256(); peak = [idle.rss]; private_peak = [idle.private]; monitor_stop = threading.Event()
            def monitor():
                while not monitor_stop.wait(.01):
                    try:
                        memory = native.memory_info(); peak[0] = max(peak[0], memory.rss); private_peak[0] = max(private_peak[0], memory.private)
                    except psutil.NoSuchProcess: return
            watcher = threading.Thread(target=monitor, daemon=True); watcher.start()
            def content():
                chunk = b'0123456789abcdef' * 4096
                for _ in range(2048): checksum.update(chunk); yield chunk
            assert receiver.request('/v1/files/' + file_msg['id'], method='PUT', stream=content())['status'] == 'uploaded'
            receiver.request('/v1/files/' + file_msg['id'] + '/complete', {'sha256': '0' * 64}, expected=400)
            assert not [p for p in (Path(tmp) / 'Received').iterdir() if p.is_file()], 'Hash failure cannot produce a delivered file'
            destination = Path(next(r['path'] for r in receiver.admin('status')['records'] if r['id'] == file_msg['id']))
            destination.write_bytes(b'Never overwrite this existing file')
            receiver.request('/v1/files/' + file_msg['id'] + '/complete', {'sha256': checksum.hexdigest()}, expected=400)
            assert destination.read_bytes() == b'Never overwrite this existing file'
            destination.unlink()
            assert receiver.request('/v1/files/' + file_msg['id'] + '/complete', {'sha256': checksum.hexdigest()})['status'] == 'delivered'
            monitor_stop.set(); watcher.join()
            received = [p for p in (Path(tmp) / 'Received').iterdir() if p.is_file()]; assert len(received) == 1
            assert received[0].stat().st_size == 128 * 1024 * 1024
            with received[0].open('rb') as f: assert hashlib.file_digest(f, 'sha256').hexdigest() == checksum.hexdigest()
            assert receiver.request('/v1/messages', file_msg)['status'] == 'delivered'
            # Interrupted upload is removed and a retry starts from zero.
            interrupted = receiver.message('file', fileName='retry.bin', size=65536, body='')
            receiver.request('/v1/messages', interrupted)
            conn = http.client.HTTPSConnection('127.0.0.1', receiver.port, context=ssl._create_unverified_context())
            conn.putrequest('PUT', '/v1/files/' + interrupted['id'])
            for key, value in {'Authorization': 'Bearer ' + receiver.access, 'X-SendInfo-Device': receiver.phone, 'Content-Length': '65536'}.items(): conn.putheader(key, value)
            conn.endheaders(); conn.send(b'x' * 100)
            for _ in range(100):
                if receiver.admin('status')['activeUploads'] == 1: break
                time.sleep(.02)
            assert receiver.admin('status')['activeUploads'] == 1
            receiver.admin('storage', {'recordsDirectory': str(Path(tmp) / 'While receiving')}, expected=409)
            receiver.admin('stop', {}, expected=409)
            conn.close()
            for _ in range(100):
                if receiver.admin('status')['activeUploads'] == 0: break
                time.sleep(.05)
            payload = b'r' * 65536
            receiver.request('/v1/files/' + interrupted['id'], method='PUT', stream=iter([payload]))
            receiver.request('/v1/files/' + interrupted['id'] + '/complete', {'sha256': hashlib.sha256(payload).hexdigest()})
            time.sleep(.25)
            after = native.memory_info()
            metrics = {'idle_working_set_mib': round(idle.rss / 1024**2, 2), 'idle_private_mib': round(idle.private / 1024**2, 2), 'peak_working_set_mib': round(peak[0] / 1024**2, 2), 'peak_private_mib': round(private_peak[0] / 1024**2, 2), 'after_working_set_mib': round(after.rss / 1024**2, 2), 'file_mib': 128, 'child_processes': len(native.children())}
            assert peak[0] - idle.rss < 48 * 1024**2, metrics
            if ui:
                from playwright.sync_api import sync_playwright, expect
                with sync_playwright() as p:
                    browser = p.chromium.launch(headless=True, channel='msedge')
                    page = browser.new_page(viewport={'width': 1100, 'height': 900})
                    errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
                    page.goto(receiver.url, wait_until='networkidle')
                    expect(page.locator('#connection')).to_have_text('接收已启动')
                    expect(page.locator('#peers')).to_contain_text('Smoke 手机 <script>')
                    page.locator('#endpoint').fill(f'https://127.0.0.1:{receiver.port}')
                    page.locator('#invite').click(); expect(page.locator('#qr')).to_be_visible()
                    page.screenshot(path=str(artifacts / 'desktop.png'), full_page=True)
                    page.set_viewport_size({'width': 390, 'height': 844}); page.emulate_media(color_scheme='dark')
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
                    page.screenshot(path=str(artifacts / 'mobile-dark.png'), full_page=True)
                    assert not errors, errors
                    browser.close()
            # Storage changes preserve existing files, pending destinations, history and pairing.
            pending_file = receiver.message('file', fileName='before-switch.txt', size=3, body='')
            receiver.request('/v1/messages', pending_file)
            new_files = Path(tmp) / 'New files'
            receiver.admin('storage', {'filesDirectory': str(new_files)})
            for message in [pending_file, receiver.message('file', fileName='after-switch.txt', size=3, body='')]:
                receiver.request('/v1/messages', message)
                receiver.request('/v1/files/' + message['id'], method='PUT', stream=iter([b'abc']))
                receiver.request('/v1/files/' + message['id'] + '/complete', {'sha256': hashlib.sha256(b'abc').hexdigest()})
            assert list((Path(tmp) / 'Received').glob('*before-switch.txt'))
            assert list(new_files.glob('*after-switch.txt'))
            assert received[0].exists()
            new_records = Path(tmp) / 'New records'
            migrated = receiver.admin('storage', {'recordsDirectory': str(new_records)})
            assert Path(migrated['backup']).is_file()
            assert (new_records / 'receiver.sqlite3').is_file()
            assert receiver.admin('status')['recordsDirectory'] == str(new_records)
            assert receiver.request('/v1/messages', msg)['status'] == 'delivered'
            assert any(r['id'] == msg['id'] and r['body'] == msg['body'] for r in receiver.admin('status')['records'])
            occupied = Path(tmp) / 'Occupied'; occupied.mkdir(); (occupied / 'receiver.sqlite3').write_bytes(b'keep me')
            receiver.admin('storage', {'recordsDirectory': str(occupied)}, expected=400)
            assert (occupied / 'receiver.sqlite3').read_bytes() == b'keep me'
            receiver.admin('storage', {'filesDirectory': str(received[0])}, expected=400)
            receiver.admin('storage', {'filesDirectory': 'relative-folder'}, expected=400)
            identity = receiver.info['deviceId']
            previous_port = receiver.port
            receiver.stop(); assert not psutil.pid_exists(native.pid)
            receiver.start(saved=True); assert receiver.info['deviceId'] == identity
            assert receiver.info['directory'] == str(new_files) and receiver.info['recordsDirectory'] == str(new_records)
            assert receiver.port == previous_port, 'Independent startup must preserve network settings'
            assert receiver.request('/v1/messages', msg)['status'] == 'delivered'
            assert receiver.request('/v1/messages', file_msg)['status'] == 'delivered'
            receiver.request('/v1/unpair', {'deviceId': receiver.phone})
            receiver.request('/v1/status', {'deviceId': receiver.phone}, expected=401)
            receiver.stop()
            assert json.loads(subprocess.check_output([str(exe), '--status', '--data-dir', tmp], text=True))['running'] is False
            (artifacts / 'metrics.json').write_text(json.dumps(metrics, indent=2), encoding='utf-8')
            print('PASS: real TLS, signed pairing, admin isolation, authenticated messages, duplicate/expiry/target checks, 128 MiB chunked file, hash mismatch, aborted upload retry, storage migration/backup/conflicts, active-upload guard, identity/receipt restart, revocation, stop' + (', UI rendering' if ui else ''))
            print(json.dumps(metrics))
        finally:
            receiver.stop()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--exe', type=Path, default=ROOT / 'components/sendinfo-receiver/target/release/sendinfo-receiver.exe')
    parser.add_argument('--ui', action='store_true')
    args = parser.parse_args()
    run(args.exe.resolve(), args.ui)
