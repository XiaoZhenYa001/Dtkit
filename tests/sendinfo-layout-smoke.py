"""Inspect styled native pages and small-window geometry in isolated data."""
import ctypes
from ctypes import wintypes
import importlib.util
from pathlib import Path
import tempfile
import time

spec=importlib.util.spec_from_file_location('window',Path(__file__).with_name('sendinfo-window-smoke.py'))
ui=importlib.util.module_from_spec(spec);spec.loader.exec_module(ui)

def run():
    artifacts=ui.ROOT/'tests/artifacts/sendinfo';artifacts.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='sendinfo-layout-') as tmp:
        receiver=ui.module.Receiver(ui.ROOT/'components/sendinfo-receiver/target/release/sendinfo-receiver.exe',Path(tmp))
        try:
            receiver.start();receiver.admin('open',{})
            hwnd=ui.wait_for(lambda:next((w[0] for w in ui.windows(receiver.process.pid) if w[1]=='SendInfo · 手机连接'),None))
            ui.wait_for(lambda:'接收已启动' in ui.read(hwnd,2))
            ui.capture(hwnd,artifacts/'styled-empty.png')
            # Text drafts survive page switches; clipboard actions stay disabled without an invitation.
            ui.user32.IsWindowEnabled.argtypes=[wintypes.HWND]
            assert not ui.user32.IsWindowEnabled(ui.control(hwnd,105))
            ui.click(hwnd,13);ui.fill(hwnd,403,'保留草稿：周末的照片与旅行计划')
            ui.click(hwnd,10);ui.fill(hwnd,101,f'https://127.0.0.1:{receiver.port}');ui.click(hwnd,102)
            ui.wait_for(lambda:ui.read(hwnd,104).startswith('{'))
            class GuiInfo(ctypes.Structure):
                _fields_=[('cbSize',wintypes.DWORD),('flags',wintypes.DWORD),('active',wintypes.HWND),('focus',wintypes.HWND),('capture',wintypes.HWND),('menu',wintypes.HWND),('move',wintypes.HWND),('caret',wintypes.HWND),('rect',wintypes.RECT)]
            ui.user32.GetGUIThreadInfo.argtypes=[wintypes.DWORD,ctypes.POINTER(GuiInfo)]
            ui.user32.SendMessageW(ui.control(hwnd,101),0x0100,9,0)
            info=GuiInfo();info.cbSize=ctypes.sizeof(info)
            thread=ui.user32.GetWindowThreadProcessId(hwnd,None)
            assert ui.user32.GetGUIThreadInfo(thread,ctypes.byref(info)) and info.focus==ui.control(hwnd,102), 'Tab navigation must focus the next action'
            receiver.pair();receiver.request('/v1/messages',receiver.message('text',body='来自手机的一条测试消息。\n原生界面，无需浏览器。'))
            ui.wait_for(lambda:ui.user32.SendMessageW(ui.control(hwnd,111),0x018B,0,0)==1)
            ui.user32.SetWindowPos.argtypes=[wintypes.HWND,wintypes.HWND,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_int,wintypes.UINT]
            ui.user32.GetClientRect.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.RECT)]
            ui.user32.GetWindowRect.argtypes=[wintypes.HWND,ctypes.POINTER(wintypes.RECT)]
            ui.user32.IsWindowVisible.argtypes=[wintypes.HWND]
            ui.user32.GetDpiForWindow.argtypes=[wintypes.HWND]
            scale=ui.user32.GetDpiForWindow(hwnd)/96
            for size in ['default','minimum']:
                if size=='minimum':
                    client=wintypes.RECT();outer=wintypes.RECT()
                    ui.user32.GetClientRect(hwnd,ctypes.byref(client));ui.user32.GetWindowRect(hwnd,ctypes.byref(outer))
                    ui.user32.SetWindowPos(hwnd,None,0,0,int(820*scale)+outer.right-outer.left-client.right,int(720*scale)+outer.bottom-outer.top-client.bottom,0x0006)
                    time.sleep(.3)
                for button,name in [(10,'pairing'),(13,'send'),(11,'received'),(12,'settings')]:
                    ui.click(hwnd,button);time.sleep(.15)
                    if button==13:assert ui.read(hwnd,403)=='保留草稿：周末的照片与旅行计划'
                    ui.capture(hwnd,artifacts/f'styled-{size}-{name}.png')
                    client=wintypes.RECT();ui.user32.GetClientRect(hwnd,ctypes.byref(client))
                    # Every visible input and action fits in the client area.
                    for identifier in [101,102,104,105,108,109,111,112,201,202,301,302,303,311,312,313,320,322,401,403,405,406,407,408,411,412,413,414]:
                        control=ui.control(hwnd,identifier)
                        if not ui.user32.IsWindowVisible(control):continue
                        rect=wintypes.RECT();ui.user32.GetWindowRect(control,ctypes.byref(rect))
                        ui.user32.MapWindowPoints.argtypes=[wintypes.HWND,wintypes.HWND,ctypes.c_void_p,wintypes.UINT]
                        ui.user32.MapWindowPoints(None,hwnd,ctypes.byref(rect),2)
                        assert 0<=rect.left<rect.right<=client.right and 0<=rect.top<rect.bottom<=client.bottom,(identifier,rect.left,rect.top,rect.right,rect.bottom)
            print('PASS: four native pages, two window sizes, preserved draft and invitation action state')
        finally:receiver.stop()

if __name__=='__main__':run()
