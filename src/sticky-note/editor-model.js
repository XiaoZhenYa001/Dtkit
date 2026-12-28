export const MAX_NOTE_LENGTH = 100000;

export function escapeNoteHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function inline(text) {
    // Only these small, literal Markdown tokens produce markup. Everything else,
    // including raw HTML, URLs, images and attributes, remains escaped text.
    const tokens = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|==[^=\n]+==|\*[^*\n]+\*|(?:^|\s)#[\p{L}\p{N}_-]{1,30}(?=$|\s|[，。！？,.;:!?]))/gu;
    let html = '';
    let cursor = 0;
    for (const match of text.matchAll(tokens)) {
        html += escapeNoteHtml(text.slice(cursor, match.index));
        const token = match[0];
        if (token.startsWith('`')) html += `<code>${escapeNoteHtml(token.slice(1, -1))}</code>`;
        else if (token.startsWith('**')) html += `<strong>${escapeNoteHtml(token.slice(2, -2))}</strong>`;
        else if (token.startsWith('~~')) html += `<del>${escapeNoteHtml(token.slice(2, -2))}</del>`;
        else if (token.startsWith('==')) html += `<mark>${escapeNoteHtml(token.slice(2, -2))}</mark>`;
        else if (token.startsWith('*')) html += `<em>${escapeNoteHtml(token.slice(1, -1))}</em>`;
        else {
            const lead = token.startsWith('#') ? '' : token[0];
            const tag = token.slice(lead.length);
            html += `${escapeNoteHtml(lead)}<span class="note-inline-tag">${escapeNoteHtml(tag)}</span>`;
        }
        cursor = match.index + token.length;
    }
    return html + escapeNoteHtml(text.slice(cursor));
}

export function noteStats(content) {
    const text = String(content ?? '');
    let fenced = false;
    let tasks = 0;
    let completed = 0;
    for (const line of text.split('\n')) {
        if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
        if (fenced) continue;
        const task = line.match(/^\s*[-*+] \[([ xX])\]\s/);
        if (task) { tasks += 1; if (task[1] !== ' ') completed += 1; }
    }
    return { characters: [...text].length, tasks, completed };
}

function renderCodeBlock(lines) {
    return `<div class="note-code-block"><button type="button" class="note-code-copy" data-copy-code aria-label="复制代码">复制</button><pre><code>${escapeNoteHtml(lines.join('\n'))}</code></pre></div>`;
}

function indentLevel(whitespace) {
    const width = whitespace.replace(/\t/g, '  ').length;
    return Math.min(3, Math.floor(width / 2));
}

export function renderNoteMarkdown(content) {
    const lines = String(content ?? '').split('\n');
    const result = [];
    let fenced = false;
    let code = [];
    let list = null;
    let quoteLines = [];
    const closeList = () => { if (list) { result.push(`</${list}>`); list = null; } };
    const closeQuote = () => {
        if (quoteLines.length) {
            result.push(`<blockquote>${quoteLines.map(inline).join('<br>')}</blockquote>`);
            quoteLines = [];
        }
    };
    for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index];
        if (/^\s*```/.test(line)) {
            closeList(); closeQuote();
            if (fenced) { result.push(renderCodeBlock(code)); code = []; }
            fenced = !fenced;
            continue;
        }
        if (fenced) { code.push(line); continue; }
        const task = line.match(/^(\s*)[-*+] \[([ xX])\]\s(.*)$/);
        const bullet = line.match(/^(\s*)[-*+] (.*)$/);
        const numbered = line.match(/^(\s*)\d+\. (.*)$/);
        if (task || bullet || numbered) {
            closeQuote();
            const nextList = numbered ? 'ol' : 'ul';
            if (list !== nextList) { closeList(); result.push(`<${nextList}>`); list = nextList; }
            const indent = indentLevel((task || bullet || numbered)[1]);
            const indentAttr = indent ? ` data-indent="${indent}"` : '';
            if (task) {
                const checked = task[2] !== ' ';
                result.push(`<li class="note-task${checked ? ' is-complete' : ''}"${indentAttr}><label><input type="checkbox" data-task-line="${index}" aria-label="标记任务：${escapeNoteHtml(task[3])}"${checked ? ' checked' : ''}><span>${inline(task[3])}</span></label></li>`);
            } else result.push(`<li${indentAttr}>${inline((numbered || bullet)[2])}</li>`);
            continue;
        }
        closeList();
        if (/^>\s?/.test(line)) {
            quoteLines.push(line.replace(/^>\s?/, ''));
            continue;
        }
        closeQuote();
        const heading = line.match(/^(#{1,4})\s+(.*)$/);
        if (heading) result.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
        else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) result.push('<hr>');
        else if (!line.trim()) result.push('<div class="note-paragraph-space" aria-hidden="true"></div>');
        else result.push(`<p>${inline(line)}</p>`);
    }
    closeList();
    closeQuote();
    if (fenced) result.push(renderCodeBlock(code));
    return result.join('');
}

export function toggleNoteTask(content, lineIndex, checked) {
    const lines = content.split('\n');
    if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= lines.length) return content;
    let fenced = false;
    for (let index = 0; index <= lineIndex; index += 1) {
        if (/^\s*```/.test(lines[index])) fenced = !fenced;
    }
    if (fenced || !/^\s*[-*+] \[[ xX]\]\s/.test(lines[lineIndex])) return content;
    lines[lineIndex] = lines[lineIndex].replace(/^(\s*[-*+] \[)[ xX](\])/, `$1${checked ? 'x' : ' '}$2`);
    return lines.join('\n');
}

export function formatNoteSelection(content, start, end, action) {
    start = Math.max(0, Math.min(content.length, start));
    end = Math.max(start, Math.min(content.length, end));
    const wraps = { bold: '**', italic: '*', code: '`', strike: '~~', highlight: '==' };
    let from = start;
    let to = end;
    let replacement;
    let selectionStart;
    let selectionEnd;
    if (action === 'codeblock') {
        const selected = content.slice(start, end) || '代码片段';
        const lead = start > 0 && content[start - 1] !== '\n' ? '\n' : '';
        const trail = end < content.length && content[end] !== '\n' ? '\n' : '';
        replacement = `${lead}\`\`\`\n${selected}\n\`\`\`${trail}`;
        selectionStart = start + lead.length + 4;
        selectionEnd = selectionStart + selected.length;
    } else if (wraps[action]) {
        const marker = wraps[action];
        const selected = content.slice(start, end);
        if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length > marker.length * 2) {
            replacement = selected.slice(marker.length, -marker.length);
            selectionStart = start; selectionEnd = start + replacement.length;
        } else if (content.slice(start - marker.length, start) === marker && content.slice(end, end + marker.length) === marker) {
            from -= marker.length; to += marker.length; replacement = selected;
            selectionStart = from; selectionEnd = from + selected.length;
        } else {
            const value = selected || ({ bold: '粗体文字', italic: '斜体文字', code: '代码', strike: '文字', highlight: '重点内容' })[action];
            replacement = marker + value + marker;
            selectionStart = start + marker.length; selectionEnd = selectionStart + value.length;
        }
    } else {
        from = start === 0 ? 0 : content.lastIndexOf('\n', start - 1) + 1;
        to = content.indexOf('\n', end > start && content[end - 1] === '\n' ? end - 1 : end);
        if (to === -1) to = content.length;
        const lines = content.slice(from, to).split('\n');
        const prefixes = { heading: '# ', list: '- ', checklist: '- [ ] ', quote: '> ', indent: '  ' };
        const patterns = { heading: /^#{1,4} /, list: /^[-*+] (?!\[[ xX]\] )/, checklist: /^[-*+] \[[ xX]\] /, quote: /^> /, indent: /^ {2}/ };
        if (action === 'outdent') replacement = lines.map(line => line.replace(/^(?: {1,2}|\t)/, '')).join('\n');
        else if (prefixes[action]) {
            const remove = lines.every(line => patterns[action].test(line));
            replacement = lines.map(line => remove ? line.replace(patterns[action], '') : prefixes[action] + line).join('\n');
        } else return null;
        selectionStart = from; selectionEnd = from + replacement.length;
    }
    const value = content.slice(0, from) + replacement + content.slice(to);
    if (value.length > MAX_NOTE_LENGTH) return null;
    return { from, to, replacement, value, selectionStart, selectionEnd };
}

export function continueNoteList(content, caret) {
    const from = caret === 0 ? 0 : content.lastIndexOf('\n', caret - 1) + 1;
    let fenced = false;
    for (const line of content.slice(0, from).split('\n')) if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) return null;
    const line = content.slice(from, caret);
    const match = line.match(/^(\s*)(?:(- \[[ xX]\] )|([-*+] )|(\d+)\. )(.*)$/);
    if (!match) return null;
    const nextBreak = content.indexOf('\n', caret);
    const remaining = content.slice(caret, nextBreak === -1 ? content.length : nextBreak);
    if (!match[5].trim() && !remaining.trim()) return { from, to: caret, replacement: '', selectionStart: from, selectionEnd: from };
    const prefix = match[2] ? '- [ ] ' : match[3] || `${Number(match[4]) + 1}. `;
    const replacement = `\n${match[1]}${prefix}`;
    if (content.length + replacement.length > MAX_NOTE_LENGTH) return null;
    return { from: caret, to: caret, replacement, selectionStart: caret + replacement.length, selectionEnd: caret + replacement.length };
}

export function findNoteMatches(content, query) {
    if (!query) return [];
    // Regex match indices refer to the original UTF-16 string. Lowercasing the
    // full document first can change its length (for example Turkish İ).
    const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return [...content.matchAll(new RegExp(literal, 'giu'))].map(match => ({ start: match.index, end: match.index + match[0].length }));
}
