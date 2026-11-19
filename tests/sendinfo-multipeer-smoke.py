"""Independent paired phones use the real HTTPS receiver concurrently."""
import concurrent.futures
import copy
import hashlib
import importlib.util
from pathlib import Path
import tempfile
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
            for _ in range(2):
                phone = copy.copy(receiver)
                phone.pair()
                phones.append(phone)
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
            receiver.admin('revoke', {'deviceId': phones[0].phone})
            phones[0].request('/v1/messages', phones[0].message(), expected=401)
            phones[1].request('/v1/messages', phones[1].message())
            print('PASS: two independently paired phones, concurrent text/files, shared message ID, isolated revocation')
        finally:
            receiver.stop()


if __name__ == '__main__':
    run()
