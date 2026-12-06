"""Independent paired phones use the real HTTPS receiver concurrently."""
import concurrent.futures
from contextlib import closing
import copy
import hashlib
import importlib.util
from pathlib import Path
import sqlite3
import tempfile
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('receiver_test', ROOT / 'tests/sendinfo-native-smoke.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def run():
    with tempfile.TemporaryDirectory(prefix='sendinfo-multipeer-') as tmp:
        receiver = module.Receiver(ROOT / 'components/sendinfo-receiver/target/release/sendinfo-receiver.exe', Path(tmp))
        try:
            receiver.start()
            phones = []
            keys = []
            for _ in range(2):
                phone = copy.copy(receiver)
                keys.append(phone.pair())
                phones.append(phone)
            assert all(not peer['online'] for peer in receiver.admin('status')['peers'])
            shared_id = str(uuid.uuid4())
            def send(phone):
                phone.request('/v1/status', {'deviceId': phone.phone})
                for n in range(10):
                    phone.request('/v1/messages', phone.message(id=shared_id if n == 0 else str(uuid.uuid4())))
                payload = phone.phone.encode() * 16384
                message = phone.message('file', id=str(uuid.uuid4()), fileName='same.bin', size=len(payload), body='')
                phone.request('/v1/messages', message)
                phone.request('/v1/files/' + message['id'], method='PUT', stream=(payload[i:i+65536] for i in range(0, len(payload), 65536)))
                phone.request('/v1/files/' + message['id'] + '/complete', {'sha256': hashlib.sha256(payload).hexdigest()})
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(send, phones))
            records = receiver.admin('status')['records']
            assert len(records) == 22
            assert len([r for r in records if r['id'] == shared_id]) == 2
            assert len(list((Path(tmp) / 'Received').glob('*.bin'))) == 2
            # One phone's abandoned file metadata must not fill another phone's quota.
            for _ in range(128):
                phones[0].request('/v1/messages', phones[0].message('file', fileName='pending.bin', size=1, body=''))
            phones[1].request('/v1/messages', phones[1].message())
            assert all(peer['online'] for peer in receiver.admin('status')['peers'])
            with closing(sqlite3.connect(Path(tmp) / 'receiver.sqlite3')) as db:
                db.execute('UPDATE peer_activity SET seen=? WHERE id=?',
                           (int(time.time() * 1000) - 46_000, phones[0].phone))
                db.commit()
            peers = {peer['id']: peer for peer in receiver.admin('status')['peers']}
            assert not peers[phones[0].phone]['online'] and peers[phones[1].phone]['online']

            source = Path(tmp) / 'outgoing.bin'
            source.write_bytes(b'Pending shared snapshot')
            sent = receiver.admin('send', {'targets': [phone.phone for phone in phones], 'filePath': str(source)})
            snapshot = Path(tmp) / 'Outgoing' / (sent['id'] + '.bin')
            assert snapshot.is_file()
            phones[0].request('/v1/inbox')
            phones[1].request('/v1/inbox/' + sent['id'] + '/ack', {'status': 'failed', 'error': 'test error'})
            phones[1].request('/v1/messages', phones[1].message(expiresAt=1), expected=400)
            assert next(peer for peer in receiver.admin('status')['peers'] if peer['id'] == phones[1].phone)['error']
            # Desktop and phone revocations cancel their own jobs immediately, even if the same key pairs again.
            for index, phone in enumerate(phones):
                old_access = phone.access
                if index == 0:
                    receiver.admin('revoke', {'deviceId': phone.phone})
                else:
                    phone.request('/v1/unpair', {'deviceId': phone.phone})
                phone.request('/v1/inbox', expected=401)
                jobs = {row['target']: row['status'] for row in receiver.admin('status')['outbox'] if row['id'] == sent['id']}
                assert jobs[phone.phone] == 'cancelled'
                if index == 0:
                    assert jobs[phones[1].phone] == 'failed'
                assert snapshot.is_file() == (index == 0)
                phone.pair(keys[index])
                assert phone.access != old_access
                peer = next(peer for peer in receiver.admin('status')['peers'] if peer['id'] == phone.phone)
                assert not peer['online'] and not peer['inbox'] and not peer['error']
                assert phone.request('/v1/inbox')['messages'] == []
            phones[1].request('/v1/messages', phones[1].message())
            print('PASS: concurrent text/files, scoped message IDs, online expiry, revocation and same-key re-pair')
        finally:
            receiver.stop()


if __name__ == '__main__':
    run()
