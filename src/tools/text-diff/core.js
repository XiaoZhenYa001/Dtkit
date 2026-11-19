// Bounded, local line and grapheme comparison. Limits prevent the UI from
// freezing on inputs whose longest-common-subsequence matrix is too large.
export const DIFF_LIMITS = Object.freeze({ chars: 500_000, lines: 10_000, lineCells: 2_000_000, graphemeCells: 250_000 });

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
// A whole-line fallback avoids splitting joined emoji on older runtimes.
const graphemes = text => segmenter ? Array.from(segmenter.segment(text), value => value.segment) : [text];
const splitLines = text => text === '' ? [] : text.replace(/\r\n?|\n/g, '\n').split('\n');

function normalize(text, options) {
    let value = options.ignoreWhitespace ? text.trim().replace(/\s+/gu, ' ') : text;
    if (options.ignoreCase) value = value.toLowerCase();
    return value;
}

// LCS on the changed middle, after removing an identical prefix and suffix.
// The input is never silently truncated: pathological comparisons fail explicitly.
function edits(a, b, equals, maxCells) {
    let start = 0;
    while (start < a.length && start < b.length && equals(a[start], b[start])) start++;
    let endA = a.length, endB = b.length;
    while (endA > start && endB > start && equals(a[endA - 1], b[endB - 1])) { endA--; endB--; }
    const n = endA - start, m = endB - start;
    const out = [];
    for (let i = 0; i < start; i++) out.push({ type: 'equal', a: i, b: i });
    if (n && m && n * m > maxCells) throw new Error('文本差异过于复杂，请缩小比较范围后重试');
    if (n && m && n * m <= maxCells) {
        const width = m + 1, matrix = new Uint32Array((n + 1) * width);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                const offset = i * width + j;
                matrix[offset] = equals(a[start + i], b[start + j])
                    ? matrix[(i + 1) * width + j + 1] + 1
                    : Math.max(matrix[(i + 1) * width + j], matrix[offset + 1]);
            }
        }
        let i = 0, j = 0;
        while (i < n && j < m) {
            if (equals(a[start + i], b[start + j])) { out.push({ type: 'equal', a: start + i++, b: start + j++ }); }
            else if (matrix[(i + 1) * width + j] >= matrix[i * width + j + 1]) out.push({ type: 'delete', a: start + i++ });
            else out.push({ type: 'insert', b: start + j++ });
        }
        while (i < n) out.push({ type: 'delete', a: start + i++ });
        while (j < m) out.push({ type: 'insert', b: start + j++ });
    } else {
        for (let i = start; i < endA; i++) out.push({ type: 'delete', a: i });
        for (let j = start; j < endB; j++) out.push({ type: 'insert', b: j });
    }
    for (let i = 0; i < a.length - endA; i++) out.push({ type: 'equal', a: endA + i, b: endB + i });
    return out;
}

function append(parts, text, changed) {
    if (!text) return;
    const last = parts.at(-1);
    if (last && last.changed === changed) last.text += text;
    else parts.push({ text, changed });
}

function tokens(text, options) {
    const parts = graphemes(text).map(raw => ({ raw, key: options.ignoreCase ? raw.toLowerCase() : raw }));
    if (!options.ignoreWhitespace) return { prefix: '', suffix: '', parts };
    const whitespace = part => /^\s+$/u.test(part.raw);
    let first = 0, last = parts.length;
    while (first < last && whitespace(parts[first])) first++;
    while (last > first && whitespace(parts[last - 1])) last--;
    const prefix = parts.slice(0, first).map(part => part.raw).join('');
    const suffix = parts.slice(last).map(part => part.raw).join('');
    const compact = [];
    for (const part of parts.slice(first, last)) {
        if (whitespace(part)) {
            if (compact.at(-1)?.space) compact.at(-1).raw += part.raw;
            else compact.push({ raw: part.raw, key: ' ', space: true });
        } else compact.push(part);
    }
    return { prefix, suffix, parts: compact };
}

function inline(left, right, options, budget) {
    budget.characters += left.length + right.length;
    if (left.length + right.length > 20_000 || budget.characters > 120_000) {
        throw new Error('差异行内容过长，请缩小比较范围后重试');
    }
    const leftTokens = tokens(left, options), rightTokens = tokens(right, options);
    const a = leftTokens.parts, b = rightTokens.parts, lhs = [], rhs = [];
    append(lhs, leftTokens.prefix, false);
    append(rhs, rightTokens.prefix, false);
    budget.cells += Math.min(a.length * b.length, DIFF_LIMITS.graphemeCells);
    if (budget.cells > 2_000_000) throw new Error('行内差异过于复杂，请缩小比较范围后重试');
    for (const op of edits(a, b, (x, y) => x.key === y.key, DIFF_LIMITS.graphemeCells)) {
        if (op.type !== 'insert') append(lhs, a[op.a].raw, op.type !== 'equal');
        if (op.type !== 'delete') append(rhs, b[op.b].raw, op.type !== 'equal');
    }
    append(lhs, leftTokens.suffix, false);
    append(rhs, rightTokens.suffix, false);
    return [lhs, rhs];
}

function side(text, index, parts) { return { number: index + 1, text, parts: parts ?? [{ text, changed: true }] }; }

export function compareTexts(left, right, options = {}) {
    if (typeof left !== 'string' || typeof right !== 'string') throw new TypeError('对比内容必须是文本');
    if (left.length + right.length > DIFF_LIMITS.chars) throw new Error('文本总长度超过 50 万字符，请缩小比较范围');
    const a = splitLines(left), b = splitLines(right);
    if (a.length + b.length > DIFF_LIMITS.lines) throw new Error('文本总行数超过 10000 行，请缩小比较范围');
    const keysA = a.map(line => normalize(line, options)), keysB = b.map(line => normalize(line, options));
    const operations = edits(keysA, keysB, (x, y) => x === y, DIFF_LIMITS.lineCells);
    const rows = [];
    let i = 0;
    const budget = { characters: 0, cells: 0 };
    while (i < operations.length) {
        const op = operations[i];
        if (op.type === 'equal') {
            rows.push({ type: 'equal', left: side(a[op.a], op.a, [{ text: a[op.a], changed: false }]), right: side(b[op.b], op.b, [{ text: b[op.b], changed: false }]) });
            i++;
            continue;
        }
        const removed = [], added = [];
        while (i < operations.length && operations[i].type !== 'equal') {
            const entry = operations[i++];
            if (entry.type === 'delete') removed.push(entry.a); else added.push(entry.b);
        }
        for (let j = 0; j < Math.max(removed.length, added.length); j++) {
            const x = removed[j], y = added[j];
            if (x !== undefined && y !== undefined) {
                const [lhs, rhs] = inline(a[x], b[y], options, budget);
                rows.push({ type: 'change', left: side(a[x], x, lhs), right: side(b[y], y, rhs) });
            } else if (x !== undefined) rows.push({ type: 'delete', left: side(a[x], x), right: null });
            else rows.push({ type: 'insert', left: null, right: side(b[y], y) });
        }
    }
    const stats = { leftLines: a.length, rightLines: b.length, added: 0, deleted: 0, changed: 0, equal: 0, changes: 0 };
    for (const row of rows) {
        const key = { insert: 'added', delete: 'deleted', change: 'changed', equal: 'equal' }[row.type];
        stats[key]++;
        if (row.type !== 'equal') stats.changes++;
    }
    return { rows, stats, truncated: false };
}
