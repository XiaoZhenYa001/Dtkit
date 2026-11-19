import { registerTool } from '../toolRegistry.js';
import { escapeHtml } from '../../core/html.js';
import { compareTexts } from './core.js';
import { template } from './template.js';
import '../../css/tools/text-diff.css';

let view = null;
const node = (v, id) => v.root.querySelector('#' + id);
const active = v => view === v && !v.controller.signal.aborted;
const EXAMPLE_LEFT = '今天的计划\n- 完成设计草稿\n- 整理文件\n下午 3 点开会\n记得休息 ☕';
const EXAMPLE_RIGHT = '今天的计划\n- 完成设计定稿\n- 整理文件\n- 发送邮件\n下午 4 点开会\n记得休息 ☕';

function settings(v) {
    return { left: node(v, 'diffLeft').value, right: node(v, 'diffRight').value,
        ignoreWhitespace: node(v, 'diffIgnoreWhitespace').checked, ignoreCase: node(v, 'diffIgnoreCase').checked };
}
function cell(side, kind, name) {
    if (!side) return `<div class="diff-cell diff-cell--empty" aria-label="${name}无对应行"><span class="diff-line-no"></span><span></span></div>`;
    const parts = side.parts.map(part => part.changed
        ? `<mark class="diff-mark">${escapeHtml(part.text)}</mark>` : escapeHtml(part.text)).join('');
    return `<div class="diff-cell diff-cell--${kind}"><span class="diff-line-no" aria-label="${name}第 ${side.number} 行">${side.number}</span><span class="diff-code">${parts || '&#8203;'}</span></div>`;
}
function selectChange(v, index, scroll = true) {
    if (!v.changes.length) return;
    v.changeIndex = (index + v.changes.length) % v.changes.length;
    v.changes.forEach((el, i) => el.classList.toggle('is-current', i === v.changeIndex));
    node(v, 'diffPosition').textContent = `${v.changeIndex + 1} / ${v.changes.length}`;
    if (scroll) v.changes[v.changeIndex].scrollIntoView({block:'nearest', inline:'nearest', behavior:'auto'});
}
function compare(v) {
    if (!active(v)) return;
    clearTimeout(v.timer); v.timer = null;
    const s = settings(v), rowsNode = node(v, 'diffRows'), status = node(v, 'diffStatus'), empty = node(v, 'diffEmpty');
    node(v, 'diffLeftCount').textContent = `${s.left.length.toLocaleString()} 字符`;
    node(v, 'diffRightCount').textContent = `${s.right.length.toLocaleString()} 字符`;
    v.changes = []; v.changeIndex = -1;
    node(v, 'diffPosition').textContent = '—'; node(v, 'diffPrev').disabled = true; node(v, 'diffNext').disabled = true;
    rowsNode.replaceChildren();
    if (!s.left && !s.right) { status.textContent = '输入两段文本后自动对比。'; empty.hidden = false; empty.textContent = '输入内容后，变化会显示在这里。'; return; }
    try {
        const result = compareTexts(s.left, s.right, s);
        if (result.truncated) throw new Error('内容过大，结果未完整生成，请缩小对比范围。');
        const { rows, stats } = result;
        rowsNode.innerHTML = rows.map(row => `<div class="diff-row" data-kind="${row.type}">${cell(row.left,row.type,'左侧')}${cell(row.right,row.type,'右侧')}</div>`).join('');
        v.changes = [...rowsNode.querySelectorAll('.diff-row:not([data-kind="equal"])')];
        empty.hidden = true;
        status.textContent = stats.changes ? `${stats.changes} 处差异 · 新增 ${stats.added} 行 · 删除 ${stats.deleted} 行 · 修改 ${stats.changed} 行` : (s.ignoreWhitespace || s.ignoreCase ? '在当前选项下无差异。' : '两侧内容一致。');
        node(v, 'diffPrev').disabled = !v.changes.length; node(v, 'diffNext').disabled = !v.changes.length;
        if (v.changes.length) selectChange(v, 0, false);
    } catch (error) {
        status.textContent = `无法完成对比：${error?.message || error}`;
        empty.hidden = false; empty.textContent = '请缩小输入范围后重试。';
    }
}
function schedule(v) {
    clearTimeout(v.timer);
    node(v, 'diffStatus').textContent = '正在更新对比…';
    node(v, 'diffPrev').disabled = true; node(v, 'diffNext').disabled = true;
    v.timer = setTimeout(() => compare(v), 160);
}
function init() {
    destroy(); const root = document.querySelector('.diff-tool'); if (!root) return;
    const v = {root, controller:new AbortController(), timer:null, changes:[], changeIndex:-1}; view = v;
    const on = (id, event, fn) => node(v,id).addEventListener(event, fn, {signal:v.controller.signal});
    on('diffLeft','input',()=>schedule(v)); on('diffRight','input',()=>schedule(v));
    on('diffIgnoreWhitespace','change',()=>compare(v)); on('diffIgnoreCase','change',()=>compare(v));
    on('diffPrev','click',()=>selectChange(v,v.changeIndex-1)); on('diffNext','click',()=>selectChange(v,v.changeIndex+1));
    on('diffSwap','click',()=>{ const l=node(v,'diffLeft'),r=node(v,'diffRight'); [l.value,r.value]=[r.value,l.value]; compare(v); });
    on('diffExample','click',()=>{ if ((node(v,'diffLeft').value || node(v,'diffRight').value) && !confirm('使用示例会替换当前输入，继续吗？')) return; node(v,'diffLeft').value=EXAMPLE_LEFT; node(v,'diffRight').value=EXAMPLE_RIGHT; compare(v); });
    on('diffClear','click',()=>{ if ((node(v,'diffLeft').value || node(v,'diffRight').value) && !confirm('清空两侧文本？')) return; node(v,'diffLeft').value=''; node(v,'diffRight').value=''; compare(v); node(v,'diffLeft').focus(); });
    compare(v);
}
function serialize() { return view ? {version:1,...settings(view)} : null; }
function restore(s) { if (!view || s?.version !== 1) return; node(view,'diffLeft').value=typeof s.left==='string'?s.left:''; node(view,'diffRight').value=typeof s.right==='string'?s.right:''; node(view,'diffIgnoreWhitespace').checked=!!s.ignoreWhitespace; node(view,'diffIgnoreCase').checked=!!s.ignoreCase; compare(view); }
function flush() { if(view && view.timer) compare(view); }
function destroy() { if (!view) return; clearTimeout(view.timer); view.controller.abort(); view=null; }
registerTool({id:'text-diff',name:'文本对比',icon:'ri-file-copy-line',colorClass:'tool-card__icon--blue',category:'dev',status:'ready',description:'逐行对比两段文本，高亮字符差异并快速定位。',template,init,destroy,serialize,restore,flush});
