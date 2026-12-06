import { registerTool } from '../toolRegistry.js';
import '../../css/tools/sendinfo.css';

let controller;
function template() {
    return `<section class="sendinfo-shell"><div class="sendinfo-card"><span class="sendinfo-eyebrow">SENDINFO</span><h2>手机连接</h2><p>把手机上的短信、文字、剪贴板和文件送到电脑。</p><div class="sendinfo-state" role="status">正在检查组件…</div><div class="sendinfo-actions"><button type="button" data-action="open" disabled>打开连接组件</button><button type="button" data-action="refresh" disabled>刷新状态</button></div><dl><div><dt>独立运行</dt><dd>关闭 DtKit 后，已经启动的接收组件仍会继续工作。</dd></div><div><dt>按需管理</dt><dd>配对、接收记录、自启动和停止操作，在组件的独立窗口完成。关闭窗口后，青绿色托盘图标仍会保留。</dd></div><div><dt>Wi-Fi 与 Tailscale</dt><dd>在组件窗口填写手机能够访问的电脑地址，生成一次性配对邀请。</dd></div></dl><p class="sendinfo-note">入口停用只隐藏本工具；完全退出与取消自启动请在组件窗口或托盘菜单操作。手机后台剪贴板读取能力仍取决于 SendInfo 与目标设备。</p></div></section>`;
}
async function init(container = document.querySelector('.sendinfo-shell')) {
    if (!container) return;
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const status = container.querySelector('.sendinfo-state');
    const openButton = container.querySelector('[data-action="open"]');
    const refreshButton = container.querySelector('[data-action="refresh"]');
    const invoke = globalThis.window?.__TAURI__?.core?.invoke;
    if (!invoke) {
        status.textContent = '请在 Windows 桌面应用中使用手机连接。';
        return;
    }

    let installed;
    let busy = false;
    let launchFailed = false;

    function showStatus(message) {
        if (!signal.aborted && status.textContent !== message) status.textContent = message;
    }

    function updateButtons() {
        if (signal.aborted) return;
        openButton.disabled = busy || installed === false;
        refreshButton.disabled = busy;
    }

    async function readStatus() {
        try {
            const result = await invoke('sendinfo_component_status');
            installed = result.installed;
            if (!installed) {
                showStatus(result.message || '尚未安装手机连接组件。');
            } else if (result.running) {
                showStatus('接收组件正在独立运行 · 点击可打开或前置窗口');
            } else {
                showStatus('接收组件未运行，打开时才会启动');
            }
        } catch (error) {
            showStatus(`读取组件状态失败：${error}`);
        }
    }

    async function refresh() {
        if (busy) return;
        launchFailed = false;
        busy = true;
        updateButtons();
        await readStatus();
        busy = false;
        updateButtons();
    }

    function refreshInBackground() {
        if (!launchFailed) void refresh();
    }

    window.addEventListener('focus', refreshInBackground, { signal });
    window.addEventListener('dtkit:power-state', event => {
        if (!event.detail?.suspended) refreshInBackground();
    }, { signal });
    refreshButton.addEventListener('click', refresh, { signal });
    openButton.addEventListener('click', async () => {
        if (busy || installed === false) return;
        launchFailed = false;
        busy = true;
        updateButtons();
        openButton.textContent = '正在打开…';
        showStatus('正在打开连接组件…');
        try {
            await invoke('open_sendinfo_component');
            if (!signal.aborted) await readStatus();
        } catch (error) {
            launchFailed = true;
            showStatus(`打开连接组件失败：${error}`);
        } finally {
            busy = false;
            if (!signal.aborted) openButton.textContent = '打开连接组件';
            updateButtons();
        }
    }, { signal });
    await refresh();
}
registerTool({ id: 'sendinfo', name: '手机连接', icon: 'ri-wifi-line', colorClass: 'tool-card__icon--green', category: 'utility', status: 'ready', template, init, destroy() { controller?.abort(); controller = null; } });
