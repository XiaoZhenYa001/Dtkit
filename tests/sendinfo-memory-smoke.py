"""Memory regression across three real window lifecycles, without a debugger."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import time

spec=importlib.util.spec_from_file_location('window_test',Path(__file__).with_name('sendinfo-window-smoke.py'))
helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)

def run():
    with tempfile.TemporaryDirectory(prefix='sendinfo-memory-') as tmp:
        receiver=helper.module.Receiver(helper.ROOT/'components/sendinfo-receiver/target/release/sendinfo-receiver.exe',Path(tmp))
        children=[]
        try:
            receiver.start();native=helper.psutil.Process(receiver.process.pid)
            baseline=helper.memory(native);cycles=[]
            for _ in range(3):
                subprocess.run([str(receiver.exe),'--open','--data-dir',tmp],check=True,timeout=35,creationflags=subprocess.CREATE_NO_WINDOW)
                hwnd=helper.wait_for(lambda:next((w[0] for w in helper.windows(native.pid) if w[1]=='SendInfo · 手机连接'),None))
                time.sleep(1)
                opened=helper.memory(native);children.extend(native.children(recursive=True))
                helper.user32.PostMessageW(hwnd,0x10,0,0)
                helper.wait_for(lambda:not receiver.admin('status')['windowOpen'])
                helper.wait_for(lambda:not native.children(recursive=True))
                closed=helper.memory(native);cycles.append({'open':opened,'closed':closed})
            report={'baseline':baseline,'cycles':cycles}
            artifact=helper.ROOT/'tests/artifacts/sendinfo/memory-regression.json'
            artifact.parent.mkdir(parents=True,exist_ok=True)
            artifact.write_text(json.dumps(report,indent=2),encoding='utf-8')
            print(json.dumps(report),flush=True)
            assert all(c['open']['private_sum_mib'] < 64 for c in cycles), 'Window private commit must stay below 64 MiB'
            assert all(c['closed']['private_sum_mib']-baseline['private_sum_mib'] < 8 for c in cycles), 'Closing window must release its allocations'
            assert all(c['open']['processes']==1 for c in cycles), 'Native management window must not launch browser processes'
            print('PASS: three window lifecycles within memory budget')
        finally:
            receiver.stop();helper.psutil.wait_procs(children,timeout=20)

if __name__=='__main__':run()
