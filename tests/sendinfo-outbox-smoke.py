"""Durable two-phone inbox, file streaming, recipient isolation and native sender UI."""
import concurrent.futures
from contextlib import closing
import copy
import hashlib
import http.client
import importlib.util
import json
from pathlib import Path
import ssl
import sqlite3
import subprocess
import tempfile
import threading
import time

ROOT=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('native',ROOT/'tests/sendinfo-window-smoke.py')
ui=importlib.util.module_from_spec(spec);spec.loader.exec_module(ui)


def download(phone, message, expected=200):
    conn=http.client.HTTPSConnection('127.0.0.1',phone.port,context=ssl._create_unverified_context(),timeout=30)
    conn.connect()
    assert hashlib.sha256(conn.sock.getpeercert(binary_form=True)).hexdigest()==phone.info['deviceId']
    conn.request('GET','/v1/inbox/'+message['id']+'/file',headers={'X-SendInfo-Device':phone.phone,'Authorization':'Bearer '+phone.access})
    response=conn.getresponse();assert response.status==expected,(response.status,response.read(1000))
    digest=hashlib.sha256();count=0
    while chunk:=response.read(65536):digest.update(chunk);count+=len(chunk)
    conn.close()
    if expected==200: assert digest.hexdigest()==message['sha256'] and count==message['size']


def run():
    with tempfile.TemporaryDirectory(prefix='sendinfo-outbox-') as tmp:
        root=Path(tmp)
        receiver=ui.module.Receiver(ROOT/'components/sendinfo-receiver/target/release/sendinfo-receiver.exe',root/'data')
        try:
            receiver.start();phones=[]
            for _ in range(3):
                phone=copy.copy(receiver);phone.pair();phones.append(phone)
            a,b,outsider=phones
            targets=[a.phone,b.phone]
            for target in [receiver.info['deviceId'],'f'*64]:receiver.admin('send',{'targets':[target],'body':'denied'},expected=400)
            receiver.admin('send',{'targets':targets,'body':'文'*32001},expected=400)
            msg=receiver.admin('send',{'targets':targets,'body':'桌面文字'*7000})
            change={'id':msg['id'],'target':a.phone}
            receiver.admin('outbox-change',dict(change,action='retry'),expected=409)
            receiver.admin('outbox-change',dict(change,target=outsider.phone,action='cancel'),expected=404)
            for phone in [a,b]:
                inbox=phone.request('/v1/inbox')['messages'];assert len(inbox)==1
                assert inbox[0]['targetDeviceId']==phone.phone and inbox[0]['id']==msg['id']
            assert outsider.request('/v1/inbox')['messages']==[]
            outsider.request('/v1/inbox/'+msg['id']+'/ack',{'status':'delivered'},expected=404)
            a.request('/v1/inbox/'+msg['id']+'/ack',{'status':'delivered'})
            a.request('/v1/inbox/'+msg['id']+'/ack',{'status':'delivered'})
            for action in ['retry','cancel']:
                receiver.admin('outbox-change',dict(change,action=action),expected=409)
            assert len(b.request('/v1/inbox')['messages'])==1
            # One stable file snapshot shared by both recipients, 128 MiB streamed.
            source=root/'same.bin';block=b'0123456789abcdef'*4096
            with source.open('wb') as f:
                for _ in range(2048):f.write(block)
            native=ui.psutil.Process(receiver.process.pid);baseline=native.memory_info().private;peak=[baseline];done=threading.Event()
            def sample():
                while not done.wait(.01):peak[0]=max(peak[0],native.memory_info().private)
            watcher=threading.Thread(target=sample,daemon=True);watcher.start()
            sent=receiver.admin('send',{'targets':targets,'filePath':str(source)})
            source.write_bytes(b'original changed after enqueue')
            file_a=next(m for m in a.request('/v1/inbox')['messages'] if m['id']==sent['id'])
            file_b=next(m for m in b.request('/v1/inbox')['messages'] if m['id']==sent['id'])
            assert file_a['size']==128*1024**2
            download(outsider,file_a,404)
            a.request('/v1/inbox/'+sent['id']+'/ack',{'status':'delivered','sha256':'0'*64},expected=400)
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(lambda pair:download(*pair),[(a,file_a),(b,file_b)]))
            a.request('/v1/inbox/'+sent['id']+'/ack',{'status':'delivered','sha256':file_a['sha256']})
            assert len(list((root/'data'/'Outgoing').glob('*.bin')))==1
            done.set();watcher.join();assert peak[0]-baseline<48*1024**2,peak
            # Moving records and restarting preserve independently pending deliveries.
            receiver.admin('storage',{'recordsDirectory':str(root/'moved')})
            receiver.stop();receiver.start(saved=True)
            for phone in phones:
                phone.port=receiver.port;phone.admin_port=receiver.admin_port;phone.secret=receiver.secret
            assert len(b.request('/v1/inbox')['messages'])==2
            b.request('/v1/inbox/'+msg['id']+'/ack',{'status':'delivered'})
            b.request('/v1/inbox/'+sent['id']+'/ack',{'status':'failed','error':'test storage full'})
            assert b.request('/v1/inbox')['messages']==[]
            retry=receiver.admin('outbox-change',{'id':sent['id'],'target':b.phone,'action':'retry'})
            assert retry['status']=='queued'
            download(b,file_b)
            b.request('/v1/inbox/'+sent['id']+'/ack',{'status':'delivered','sha256':file_b['sha256']})
            assert not list((root/'data'/'Outgoing').glob('*.bin'))
            # Native UI selects two distinct identities and submits exactly those targets.
            receiver.admin('open',{})
            hwnd=ui.wait_for(lambda:next((w[0] for w in ui.windows(receiver.process.pid) if w[1]=='SendInfo · 手机连接'),None))
            ui.click(hwnd,13)
            ui.wait_for(lambda:ui.user32.SendMessageW(ui.control(hwnd,401),0x018B,0,0)==3)
            ui.user32.SendMessageW(ui.control(hwnd,401),0x0185,1,0)
            ui.user32.SendMessageW(ui.control(hwnd,401),0x0185,1,1)
            ui.fill(hwnd,403,'native multi-select text');ui.click(hwnd,407)
            ui.wait_for(lambda:'2 台' in ui.read(hwnd,4))
            assert ui.read(hwnd,403)=='', 'Queued text should clear the submitted draft'
            ui.fill(hwnd,405,str(source));ui.click(hwnd,408)
            ui.wait_for(lambda:len(receiver.admin('status')['outbox'])==8)
            ui.wait_for(lambda:ui.read(hwnd,405)=='')
            missing=str(root/'missing.bin')
            previous_feedback=ui.read(hwnd,4)
            ui.fill(hwnd,405,missing);ui.click(hwnd,408)
            ui.wait_for(lambda:ui.read(hwnd,4) not in (previous_feedback,'正在准备发送任务…'))
            assert ui.read(hwnd,405)==missing, 'Failed preparation should preserve the selected path'
            assert len(receiver.admin('status')['outbox'])==8
            ui.click(hwnd,406)
            picker=ui.wait_for(lambda:next((w[0] for child in ui.psutil.Process(receiver.process.pid).children() for w in ui.windows(child.pid) if w[2]=='#32770'),None))
            ui.user32.PostMessageW(picker,0x0010,0,0)
            ui.wait_for(lambda:not ui.psutil.Process(receiver.process.pid).children())
            artifact=ROOT/'tests/artifacts/sendinfo/outbox-native.png';artifact.parent.mkdir(parents=True,exist_ok=True);ui.capture(hwnd,artifact)
            # Pending rows must never disappear behind the recent-history limit.
            for row in receiver.admin('status')['outbox']:
                if row['status'] in ['queued','failed']:
                    receiver.admin('outbox-change',{'id':row['id'],'target':row['target'],'action':'cancel'})
            for i in range(64):receiver.admin('send',{'targets':[a.phone],'body':f'pending-{i}'})
            rows=receiver.admin('status')['outbox']
            pending=[r for r in rows if r['status']=='queued']
            assert len(pending)==64,len(pending)
            for row in pending:receiver.admin('outbox-change',{'id':row['id'],'target':row['target'],'action':'cancel'})
            rows=receiver.admin('status')['outbox']
            assert len(rows)==50 and all(r['status']=='cancelled' for r in rows)
            # Upgrade an actual legacy schema, keeping protected payloads and pending deliveries.
            pending_id=receiver.admin('send',{'targets':[a.phone],'body':'survive metadata migration'})['id']
            receiver.stop()
            with closing(sqlite3.connect(root/'moved'/'receiver.sqlite3')) as db:
                assert db.execute("SELECT typeof(title) FROM outbox LIMIT 1").fetchone()[0]=='blob'
                db.execute('ALTER TABLE outbox DROP COLUMN title');db.execute('ALTER TABLE outbox DROP COLUMN kind')
                db.commit()
            receiver.start(saved=True)
            a.port=receiver.port
            assert any(m['id']==pending_id for m in a.request('/v1/inbox')['messages'])
            assert next(r for r in receiver.admin('status')['outbox'] if r['id']==pending_id)['title']=='电脑文字'
            with closing(sqlite3.connect(root/'moved'/'receiver.sqlite3')) as db:
                assert all(isinstance(r[0],bytes) and '电脑文字'.encode() not in r[0] for r in db.execute('SELECT title FROM outbox'))
            print(json.dumps({'twoPhoneInbox':'passed','authorizationIsolation':'passed','snapshotFileMiB':128,'peakPrivateGrowthMiB':round((peak[0]-baseline)/1024**2,2),'restartAndMigration':'passed','nativeMultiSelectAndFilePicker':'passed'}))
        finally:receiver.stop()


if __name__=='__main__':run()
