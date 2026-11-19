"""Compare a baseline executable with the styled UI under the same isolated workload."""
import argparse
import ctypes
from ctypes import wintypes
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import time

spec=importlib.util.spec_from_file_location('window',Path(__file__).with_name('sendinfo-window-smoke.py'))
ui=importlib.util.module_from_spec(spec);spec.loader.exec_module(ui)
kernel=ctypes.WinDLL('kernel32');kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];kernel.OpenProcess.restype=wintypes.HANDLE
kernel.CloseHandle.argtypes=[wintypes.HANDLE]
ui.user32.GetGuiResources.argtypes=[wintypes.HANDLE,wintypes.DWORD]

def measure(exe):
    with tempfile.TemporaryDirectory(prefix='sendinfo-style-budget-') as tmp:
        receiver=ui.module.Receiver(exe,Path(tmp));handle=None
        try:
            receiver.start();process=ui.psutil.Process(receiver.process.pid)
            handle=kernel.OpenProcess(0x0400,False,process.pid)
            def sample():return {**ui.memory(process),'gdi':ui.user32.GetGuiResources(handle,0),'user':ui.user32.GetGuiResources(handle,1)}
            def idle_cpu():
                before=sum(process.cpu_times()[:2]);start=time.monotonic();time.sleep(4)
                return round((sum(process.cpu_times()[:2])-before)/(time.monotonic()-start)*100,3)
            report={'cold':sample(),'backgroundCpuOneCorePercent':idle_cpu(),'cycles':[]}
            for cycle in range(6):
                subprocess.run([str(exe),'--open','--data-dir',tmp],check=True,timeout=35,creationflags=subprocess.CREATE_NO_WINDOW)
                hwnd=ui.wait_for(lambda:next((w[0] for w in ui.windows(process.pid) if w[1]=='SendInfo · 手机连接'),None))
                ui.wait_for(lambda:'接收已启动' in ui.read(hwnd,2))
                for identifier in [10,13,11,12]:ui.click(hwnd,identifier)
                time.sleep(.2)
                opened=sample()
                if cycle==0:report['openCpuOneCorePercent']=idle_cpu()
                ui.user32.PostMessageW(hwnd,0x10,0,0)
                ui.wait_for(lambda:not receiver.admin('status')['windowOpen'])
                report['cycles'].append({'open':opened,'closed':sample()})
            assert all(c['open']['processes']==1 for c in report['cycles'])
            assert report['cycles'][-1]['closed']['gdi']<=report['cycles'][0]['closed']['gdi']+2,report
            assert report['cycles'][-1]['closed']['user']<=report['cycles'][0]['closed']['user']+2,report
            return report
        finally:
            if handle:kernel.CloseHandle(handle)
            receiver.stop()

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--baseline',type=Path,required=True);args=parser.parse_args()
    before=measure(args.baseline.resolve())
    after=measure(ui.ROOT/'components/sendinfo-receiver/target/release/sendinfo-receiver.exe')
    peak=lambda result: max(c['open']['private_sum_mib'] for c in result['cycles'])
    report={'before':before,'after':after,'extraOpenPrivateMiB':round(peak(after)-peak(before),2),'extraColdPrivateMiB':round(after['cold']['private_sum_mib']-before['cold']['private_sum_mib'],2)}
    (ui.ROOT/'tests/artifacts/sendinfo/style-budget.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report),flush=True)
    assert report['extraOpenPrivateMiB']<=5, 'Styled UI exceeds the additional 5 MiB private-commit budget'
    assert report['extraColdPrivateMiB']<=1, 'Styling must not allocate substantial memory before opening'
    print('PASS: native UI within incremental memory budget; no growing GDI/USER handle count')
