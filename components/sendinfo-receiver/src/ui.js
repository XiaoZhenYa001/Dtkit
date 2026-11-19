const $ = id => document.getElementById(id);
const access = location.hash.slice(1) || sessionStorage.getItem('sendinfo-access');
if (access) sessionStorage.setItem('sendinfo-access', access);
history.replaceState(null, '', '/');
let snapshot, stopped = false, loading = false, qrUrl, peerRevision = '', recordRevision = '', inviteExpiry = 0;
const storageDirty = new Set();
function feedback(message) { $('feedback').textContent = message; }
async function api(path, body) {
    const response = await fetch(`/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || (response.status === 401 ? '管理会话已失效，请重新打开组件。' : `请求失败：${response.status}`)); }
    return response.json();
}
function text(tag, value, className = '') { const node = document.createElement(tag); node.textContent = value; node.className = className; return node; }
function peers(values) {
    const revision = JSON.stringify(values); if (revision === peerRevision) return; peerRevision = revision;
    $('peers').replaceChildren();
    if (!values.length) $('peers').append(text('p', '还没有配对设备。', 'empty'));
    for (const peer of values) {
        const row = text('div', '', 'row'); row.append(text('strong', peer.name), text('p', peer.id, 'small'));
        const button = text('button', '解除配对'); button.addEventListener('click', () => action(button, async () => { await api('revoke', { deviceId: peer.id }); feedback('已撤销这台设备的访问权限。'); }));
        row.append(button); $('peers').append(row);
    }
}
function records(values) {
    const revision = JSON.stringify(values); if (revision === recordRevision) return; recordRevision = revision;
    $('records').replaceChildren();
    if (!values.length) $('records').append(text('p', '收到的内容会出现在这里。', 'empty'));
    const kinds = { sms: '短信', clipboard: '剪贴板', text: '文字', file: '文件' };
    const states = { delivered: '已送达', ready: '等待上传', uploading: '接收中', uploaded: '等待校验' };
    for (const record of values) {
        const row = text('article', '', 'row');
        row.append(text('strong', record.title || kinds[record.kind]), text('p', `${kinds[record.kind]} · ${states[record.status] || record.status} · ${new Date(record.updated).toLocaleString()}`, 'small'));
        if (record.body) row.append(text('div', record.body, 'body'));
        if (record.path) row.append(text('p', record.path, 'small'));
        $('records').append(row);
    }
}
async function refresh() {
    if (stopped || loading || document.hidden) return;
    loading = true;
    try {
        snapshot = await api('status'); $('connection').textContent = '接收已启动';
        $('portHint').textContent = `接收端口 ${snapshot.port}，例如 https://192.168.1.10:${snapshot.port}；Tailscale 可填写 100.x 地址或设备域名。`;
        $('directory').textContent = snapshot.directory;
        if (!storageDirty.has('filesDirectory')) $('filesDirectory').value = snapshot.directory;
        if (!storageDirty.has('recordsDirectory')) $('recordsDirectory').value = snapshot.recordsDirectory;
        $('limits').textContent = `单个文件上限 ${(snapshot.maxFileBytes / 1024 ** 3).toFixed(1)} GiB，同时最多接收 2 个文件。`;
        $('autostart').checked = snapshot.autostart; $('startupWarning').textContent = snapshot.startupWarning || '';
        $('uploadCount').textContent = snapshot.activeUploads ? `${snapshot.activeUploads} 个文件正在接收` : '当前没有正在上传的文件';
        $('pending').hidden = !snapshot.pending;
        if (snapshot.pending) { $('pendingName').textContent = snapshot.pending.name; $('pendingId').textContent = `设备指纹：${snapshot.pending.deviceId}`; }
        if (inviteExpiry && Date.now() > inviteExpiry) { $('invitation').hidden = true; if (qrUrl) URL.revokeObjectURL(qrUrl); qrUrl = null; inviteExpiry = 0; }
        peers(snapshot.peers); records(snapshot.records);
    } catch (error) { $('connection').textContent = '连接不可用'; feedback(error.message); }
    finally { loading = false; }
}
async function action(button, task) { button.disabled = true; try { await task(); await refresh(); } catch (error) { feedback(error.message); } finally { button.disabled = false; } }
$('invite').addEventListener('click', () => action($('invite'), async () => {
    const result = await api('invite', { endpoint: $('endpoint').value.trim() });
    if (qrUrl) URL.revokeObjectURL(qrUrl);
    qrUrl = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' })); $('qr').src = qrUrl;
    $('inviteText').value = result.invitation; $('invitation').hidden = false; inviteExpiry = result.expiresAt;
    $('expiry').textContent = `邀请有效至 ${new Date(result.expiresAt).toLocaleTimeString()}，扫码后请在此确认。`; feedback('已创建一次性邀请。');
}));
$('copyInvite').addEventListener('click', () => action($('copyInvite'), async () => { await navigator.clipboard.writeText($('inviteText').value); feedback('邀请已复制。'); }));
for (const [id, accept] of [['approve', true], ['reject', false]]) $(id).addEventListener('click', () => action($(id), async () => { await api('approve', { requestId: snapshot.pending.requestId, accept }); $('invitation').hidden = true; feedback(accept ? '已同意，等待手机保存配对结果。' : '已拒绝配对。'); }));
$('autostart').addEventListener('change', () => action($('autostart'), async () => { await api('autostart', { enabled: $('autostart').checked }); feedback('独立自启动设置已保存。'); }));
$('stop').addEventListener('click', () => action($('stop'), async () => { await api('stop', {}); stopped = true; $('connection').textContent = '组件已停止'; feedback('接收组件正在退出。'); document.querySelectorAll('button,input').forEach(node => { node.disabled = true; }); }));
for (const [field, pick, save] of [['filesDirectory', 'pickFiles', 'saveFiles'], ['recordsDirectory', 'pickRecords', 'saveRecords']]) {
    $(field).addEventListener('input', () => storageDirty.add(field));
    $(pick).addEventListener('click', () => action($(pick), async () => {
        const result = await api('pick-folder', {});
        if (result.path) { $(field).value = result.path; storageDirty.add(field); feedback('已选择目录，点击保存后生效。'); }
    }));
    $(save).addEventListener('click', () => action($(save), async () => {
        const path = $(field).value.trim();
        if (!path) throw new Error('请先选择或输入目录。');
        const result = await api('storage', { [field]: path });
        storageDirty.delete(field);
        feedback(result.backup ? `记录已迁移，原记录备份：${result.backup}` : '存储目录已保存。');
    }));
}
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, 2500);
refresh();
