"""Exercise the native component window, tray and memory lifecycle.

Uses an isolated receiver. No user data,
clipboard or production startup registration is changed.
"""
import ctypes
from ctypes import wintypes
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('receiver_smoke', Path(__file__).with_name('sendinfo-native-smoke.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
psutil = module.psutil
user32 = ctypes.WinDLL('user32', use_last_error=True)
user32.SetProcessDpiAwarenessContext.argtypes=[ctypes.c_void_p]
user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
CALLBACK = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = [CALLBACK, wintypes.LPARAM]


def windows(pid):
    found = []
    @CALLBACK
    def visit(hwnd, _):
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid:
            title = ctypes.create_unicode_buffer(512)
            cls = ctypes.create_unicode_buffer(128)
            user32.GetWindowTextW(hwnd, title, 512)
            user32.GetClassNameW(hwnd, cls, 128)
            found.append((hwnd, title.value, cls.value))
        return True
    user32.EnumWindows(visit, 0)
    return found


def wait_for(check, seconds=25, *, message=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        result = check()
        if result: return result
        time.sleep(.1)
    raise AssertionError('Timed out: ' + (message or getattr(check, '__name__', str(check))))


def memory(process):
    values = []
    for child in [process, *process.children(recursive=True)]:
        try: values.append(child.memory_info())
        except psutil.NoSuchProcess: pass
    return {'processes': len(values), 'working_set_sum_mib': round(sum(v.rss for v in values) / 1024**2, 2), 'private_sum_mib': round(sum(v.private for v in values) / 1024**2, 2)}


user32.GetDlgItem.argtypes = [wintypes.HWND, ctypes.c_int]
user32.GetDlgItem.restype = wintypes.HWND
user32.SendMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.SendMessageW.restype = wintypes.LPARAM
user32.SetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPCWSTR]
user32.IsWindowEnabled.argtypes = [wintypes.HWND]


def control(hwnd, identifier):
    result=user32.GetDlgItem(hwnd,identifier)
    assert result, identifier
    return result


def read(hwnd, identifier):
    target=control(hwnd,identifier)
    size=user32.SendMessageW(target,0x000E,0,0)
    text=ctypes.create_unicode_buffer(size+1)
    user32.SendMessageW(target,0x000D,size+1,ctypes.addressof(text))
    return text.value


def click(hwnd, identifier):
    user32.SetForegroundWindow.argtypes=[wintypes.HWND]
    user32.SetForegroundWindow(hwnd)
    user32.SendMessageW(control(hwnd,identifier),0x00F5,0,0)


def fill(hwnd, identifier, value):
    text=ctypes.create_unicode_buffer(value)
    assert user32.SendMessageW(control(hwnd,identifier),0x000C,0,ctypes.addressof(text))
    assert read(hwnd,identifier)==value


def capture(hwnd, path):
    # Render this test window into a bitmap, without capturing unrelated desktop content.
    from PIL import Image
    gdi=ctypes.WinDLL('gdi32')
    user32.GetWindowRect.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.RECT)]
    user32.GetDC.argtypes=[wintypes.HWND];user32.GetDC.restype=wintypes.HDC
    user32.ReleaseDC.argtypes=[wintypes.HWND,wintypes.HDC]
    user32.PrintWindow.argtypes=[wintypes.HWND,wintypes.HDC,wintypes.UINT]
    gdi.CreateCompatibleDC.argtypes=[wintypes.HDC];gdi.CreateCompatibleDC.restype=wintypes.HDC
    gdi.CreateCompatibleBitmap.argtypes=[wintypes.HDC,ctypes.c_int,ctypes.c_int];gdi.CreateCompatibleBitmap.restype=wintypes.HBITMAP
    gdi.SelectObject.argtypes=[wintypes.HDC,wintypes.HGDIOBJ];gdi.SelectObject.restype=wintypes.HGDIOBJ
    gdi.GetBitmapBits.argtypes=[wintypes.HBITMAP,wintypes.LONG,ctypes.c_void_p]
    gdi.DeleteObject.argtypes=[wintypes.HGDIOBJ];gdi.DeleteDC.argtypes=[wintypes.HDC]
    rect=wintypes.RECT();user32.GetWindowRect(hwnd,ctypes.byref(rect))
    width,height=rect.right-rect.left,rect.bottom-rect.top
    dc=user32.GetDC(hwnd);memory_dc=gdi.CreateCompatibleDC(dc);bitmap=gdi.CreateCompatibleBitmap(dc,width,height)
    previous=gdi.SelectObject(memory_dc,bitmap)
    try:
        assert user32.PrintWindow(hwnd,memory_dc,2)
        pixels=ctypes.create_string_buffer(width*height*4)
        assert gdi.GetBitmapBits(bitmap,len(pixels),pixels)
        Image.frombuffer('RGB',(width,height),pixels,'raw','BGRX',0,1).save(path)
    finally:
        gdi.SelectObject(memory_dc,previous);gdi.DeleteObject(bitmap);gdi.DeleteDC(memory_dc);user32.ReleaseDC(hwnd,dc)


def check_paired_selection(hwnd, receiver):
    selected_phone, selected_access = receiver.phone, receiver.access
    receiver.pair(name='A 手机')
    first_phone = receiver.phone
    receiver.pair(name='Z 手机')
    last_phone = receiver.phone
    receiver.phone, receiver.access = selected_phone, selected_access

    paired = control(hwnd,111)
    revoke = control(hwnd,112)
    list_count = lambda: user32.SendMessageW(paired,0x018B,0,0)  # LB_GETCOUNT
    selection = lambda: user32.SendMessageW(paired,0x0188,0,0)  # LB_GETCURSEL
    wait_for(lambda:list_count()==3 and not user32.IsWindowEnabled(revoke),
             message='show three paired devices without selecting one')
    peers = receiver.admin('status')['peers']
    assert [peer['id'] for peer in peers] == [first_phone, selected_phone, last_phone]
    assert user32.SendMessageW(paired,0x0186,1,0) == 1  # LB_SETCURSEL
    user32.SendMessageW(hwnd,0x0111,(1 << 16) | 111,paired)  # WM_COMMAND / LBN_SELCHANGE
    wait_for(lambda:user32.IsWindowEnabled(revoke), message='enable revoke after choosing a device')

    receiver.admin('revoke', {'deviceId': first_phone})
    wait_for(lambda:list_count()==2 and selection()==0 and user32.IsWindowEnabled(revoke),
             message='preserve the selected device when its row moves')

    click(hwnd,112)
    wait_for(lambda:list_count()==1 and selection()==-1 and not user32.IsWindowEnabled(revoke),
             message='clear the selection and disable revoke when the selected device is removed')
    assert [peer['id'] for peer in receiver.admin('status')['peers']] == [last_phone]


def run(exe=ROOT/'components/sendinfo-receiver/target/release/sendinfo-receiver.exe'):
    artifacts=ROOT/'tests/artifacts/sendinfo';artifacts.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='sendinfo-window-') as tmp:
        receiver=module.Receiver(exe,Path(tmp))
        try:
            receiver.start();native=psutil.Process(receiver.process.pid)
            assert not native.children() and not receiver.admin('status')['windowOpen']
            tray=[w for w in windows(native.pid) if w[2]=='tray_icon_app'];assert len(tray)==1
            metrics={'tray_only':memory(native)}
            def open_window():subprocess.run([str(exe),'--open','--data-dir',tmp],check=True,timeout=35,creationflags=subprocess.CREATE_NO_WINDOW)
            open_window()
            hwnd=wait_for(lambda:next((w[0] for w in windows(native.pid) if w[1]=='SendInfo · 手机连接'),None))
            wait_for(lambda:'接收已启动' in read(hwnd,2))
            open_window();assert [w[0] for w in windows(native.pid) if w[1]=='SendInfo · 手机连接']==[hwnd]
            user32.ShowWindow.argtypes=[wintypes.HWND,ctypes.c_int]
            user32.IsIconic.argtypes=[wintypes.HWND]
            user32.ShowWindow(hwnd,6)
            wait_for(lambda:user32.IsIconic(hwnd))
            open_window()
            wait_for(lambda:not user32.IsIconic(hwnd))
            assert [w[0] for w in windows(native.pid) if w[1]=='SendInfo · 手机连接']==[hwnd], 'Open must restore the existing window'
            assert not native.children(), 'Native controls must not start a browser'
            fill(hwnd,101,f'https://127.0.0.1:{receiver.port}');click(hwnd,102)
            try: wait_for(lambda:read(hwnd,104).startswith('{'))
            except Exception:
                capture(hwnd,artifacts/'native-failure.png')
                print('Native feedback:',repr(read(hwnd,4)), 'endpoint:',repr(read(hwnd,101)),flush=True)
                raise
            invitation=json.loads(read(hwnd,104));assert invitation['fingerprint']==receiver.info['deviceId']
            assert user32.IsWindowEnabled(control(hwnd,105)), 'Copy requires a current invitation'
            assert user32.SendMessageW(control(hwnd,106),0x0173,0,0), 'QR bitmap must exist'
            capture(hwnd,artifacts/'native-pairing.png')
            import zxingcpp
            from PIL import Image
            decoded=zxingcpp.read_barcode(Image.open(artifacts/'native-pairing.png'))
            assert decoded and json.loads(decoded.text)==invitation, 'Rendered QR must decode to the current invitation'
            # Exercise the actual approval button through signed pairing, without clipboard writes.
            original_admin=receiver.admin
            approved_in_window = False
            def approve_in_window(path,body=None,expected=200,headers=None):
                nonlocal approved_in_window
                if path=='approve' and body['accept'] and not approved_in_window:
                    approved_in_window = True
                    wait_for(lambda:'Smoke 手机' in read(hwnd,107));click(hwnd,108)
                    wait_for(lambda:len(original_admin('status')['peers'])==1)
                    return {'ok':True}
                return original_admin(path,body,expected,headers)
            receiver.admin=approve_in_window
            receiver.pair(invitation=invitation);receiver.admin=original_admin
            wait_for(lambda:not read(hwnd,104) and not user32.IsWindowEnabled(control(hwnd,105))
                     and not user32.SendMessageW(control(hwnd,106),0x0173,0,0),
                     message='clear the consumed invitation and QR code, and disable copying')
            click(hwnd,12)
            original=read(hwnd,301);click(hwnd,302)
            dialog=wait_for(lambda:next((w for child in native.children() for w in windows(child.pid) if w[2]=='#32770'),None))
            user32.PostMessageW(dialog[0],0x0010,0,0)
            wait_for(lambda:not native.children())
            assert read(hwnd,301)==original
            files=str(Path(tmp)/'Files from window');fill(hwnd,301,files);click(hwnd,303)
            wait_for(lambda:receiver.admin('status')['directory']==files)
            records=str(Path(tmp)/'Records from window');fill(hwnd,311,records);click(hwnd,313)
            wait_for(lambda:receiver.admin('status')['recordsDirectory']==records)
            wait_for(lambda:'记录已迁移' in read(hwnd,4))
            capture(hwnd,artifacts/'native-settings.png')
            msg=receiver.message('sms',body='独立窗口中的短信测试');receiver.request('/v1/messages',msg)
            click(hwnd,11);wait_for(lambda:msg['body'] in read(hwnd,202))
            capture(hwnd,artifacts/'native-records.png')
            metrics['window_open']=memory(native)
            long_text='L'*120000+'__END_OF_RECORD__'
            receiver.request('/v1/messages',receiver.message(body=long_text))
            wait_for(lambda:'__END_OF_RECORD__' in read(hwnd,202))
            records_list=control(hwnd,201)
            assert user32.SendMessageW(records_list,0x0186,1,0)==1  # LB_SETCURSEL
            user32.SendMessageW(hwnd,0x0111,(1 << 16) | 201,records_list)  # LBN_SELCHANGE
            wait_for(lambda:msg['body'] in read(hwnd,202))
            receiver.request('/v1/messages',receiver.message(body='New message while reading earlier record'))
            wait_for(lambda:user32.SendMessageW(records_list,0x0188,0,0)==2)  # LB_GETCURSEL
            assert msg['body'] in read(hwnd,202), 'A selected record should stay open as new records arrive'
            assert not native.children()
            user32.PostMessageW(hwnd,0x0010,0,0);wait_for(lambda:not receiver.admin('status')['windowOpen'])
            assert receiver.request('/v1/messages',receiver.message(body='Received after window closed'))['status']=='delivered'
            metrics['window_closed']=memory(native)
            assert metrics['window_open']['private_sum_mib'] < 16, metrics
            assert metrics['window_closed']['private_sum_mib'] < 12, metrics
            user32.PostMessageW(tray[0][0],6002,0,0x0202)
            hwnd=wait_for(lambda:next((w[0] for w in windows(native.pid) if w[1]=='SendInfo · 手机连接'),None))
            click(hwnd,11);wait_for(lambda:'Received after window closed' in read(hwnd,202))
            click(hwnd,10);check_paired_selection(hwnd,receiver)
            # Exit while the helper dialog is open: the owned helper must not be orphaned.
            click(hwnd,12);click(hwnd,312)
            picker=wait_for(lambda:next((child for child in native.children() if any(w[2]=='#32770' for w in windows(child.pid))),None))
            receiver.admin('stop',{});receiver.process.wait(timeout=10)
            picker.wait(timeout=10)
            assert not psutil.pid_exists(native.pid)
            # A receiver crash must also release its picker without relying on normal cleanup.
            receiver.start(saved=True);native=psutil.Process(receiver.process.pid);open_window()
            hwnd=wait_for(lambda:next((w[0] for w in windows(native.pid) if w[1]=='SendInfo · 手机连接'),None))
            click(hwnd,12);click(hwnd,302)
            picker=wait_for(lambda:next((child for child in native.children() if any(w[2]=='#32770' for w in windows(child.pid))),None))
            receiver.process.kill();receiver.process.wait(timeout=10);picker.wait(timeout=10)
            (artifacts/'window-metrics.json').write_text(json.dumps(metrics,indent=2),encoding='utf-8')
            print('PASS: native controls, single window, QR, approval, paired-device selection, folder dialog, storage migration, records, tray reopen, background receiving, explicit exit')
            print(json.dumps(metrics))
        finally:receiver.stop()


if __name__=='__main__':run()
