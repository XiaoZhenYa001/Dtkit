import { registerTool } from '../toolRegistry.js';
import '../../css/tools/sendinfo.css';

let controller;
function template() {
    return `<section class="sendinfo-shell"><div class="sendinfo-card"><span class="sendinfo-eyebrow">SENDINFO</span><h2>手机连接</h2><p>把手机上的短信、文字、剪贴板和文件送到电脑。</p><div class="sendinfo-state" role="status">正在检查组件…</div><div class="sendinfo-actions"><button type="button" data-action="open">打开连接组件</button><button type="button" data-action="refresh">刷新状态</button></div><dl><div><dt>独立运行</dt><dd>关闭 DtKit 后，已经启动的接收组件仍会继续工作。</dd></div><div><dt>按需管理</dt><dd>配对、接收记录、自启动和停止操作，在组件的独立窗口完成。关闭窗口后，青绿色托盘图标仍会保留。</dd></div><div><dt>Wi-Fi 与 Tailscale</dt><dd>在组件窗口填写手机能够访问的电脑地址，生成一次性配对邀请。</dd></div></dl><p class="sendinfo-note">入口停用只隐藏本工具；完全退出与取消自启动请在组件窗口或托盘菜单操作。手机后台剪贴板读取能力仍取决于 SendInfo 与目标设备。</p></div></section>`;
}
async function init(container = document.querySelector('.sendinfo-shell')) {
    if (!container) return;
    controller?.abort(); const current = new AbortController(); controller = current;
    const status = container.querySelector('.sendinfo-state');
    const invoke = globalThis.window?.__TAURI__?.core?.invoke;
    let statusRevision = 0;
    async function refresh() {
        const revision = ++statusRevision;
        if (!invoke) { status.textContent = '请在 Windows 桌面应用中使用手机连接。'; return; }
        try { const result = await invoke('sendinfo_component_status'); if (current.signal.aborted || revision !== statusRevision) return; status.textContent = !result.installed ? result.message : result.running ? '接收组件正在独立运行 · 点击可打开或前置窗口' : '接收组件未运行，打开时才会启动'; }
        catch (error) { if (!current.signal.aborted && revision === statusRevision) status.textContent = String(error); }
    }
    window.addEventListener('focus', refresh, { signal: current.signal });
    window.addEventListener('dtkit:power-state', event => { if (!event.detail?.suspended) void refresh(); }, { signal: current.signal });
    container.querySelector('[data-action="refresh"]').addEventListener('click', refresh, { signal: current.signal });
    container.querySelector('[data-action="open"]').addEventListener('click', async event => {
        if (!invoke) return;
        const button = event.currentTarget; button.disabled = true; button.textContent = '正在打开…';
        try { await invoke('open_sendinfo_component'); await refresh(); }
        catch (error) { if (!current.signal.aborted) status.textContent = String(error); }
        finally { button.disabled = false; button.textContent = '打开连接组件'; }
    }, { signal: current.signal });
    await refresh();
}
registerTool({ id: 'sendinfo', name: '手机连接', icon: 'ri-wifi-line', colorClass: 'tool-card__icon--green', category: 'utility', status: 'ready', template, init, destroy() { controller?.abort(); controller = null; } });
