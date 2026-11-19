import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTexts } from '../src/tools/text-diff/core.js';

test('aligns inserted, removed and modified lines with their original line numbers', () => {
    const { rows, stats } = compareTexts('one\ntwo old\nkeep\nremove', 'one\ntwo new\nkeep\ninsert\nagain');
    assert.deepEqual(rows.map(row => [row.type, row.left?.number ?? null, row.right?.number ?? null]), [
        ['equal', 1, 1], ['change', 2, 2], ['equal', 3, 3], ['change', 4, 4], ['insert', null, 5]
    ]);
    assert.deepEqual(rows[1].left.parts, [{ text: 'two ', changed: false }, { text: 'old', changed: true }]);
    assert.deepEqual(rows[1].right.parts, [{ text: 'two ', changed: false }, { text: 'new', changed: true }]);
    assert.equal(stats.changes, 3);
});

test('repeated lines and blank lines do not hide an insertion', () => {
    const { rows } = compareTexts('a\n\na\nend', 'a\nx\n\na\nend');
    assert.deepEqual(rows.map(row => row.type), ['equal', 'insert', 'equal', 'equal', 'equal']);
    assert.equal(rows[1].right.text, 'x');
    assert.equal(rows[2].left.number, 2);
    assert.equal(rows[2].right.number, 3);
});

test('preserves original text including final newline and handles CRLF and CR as lines', () => {
    const a = 'alpha\r\n\r\nbeta\r', b = 'alpha\n\nbeta\nlast';
    const { rows } = compareTexts(a, b);
    for (const [key, original] of [['left', a], ['right', b]]) {
        const sides = rows.map(row => row[key]).filter(Boolean);
        assert.equal(sides.map(s => s.text).join('\n'), original.replace(/\r\n?|\n/g, '\n'));
        for (const s of sides) assert.equal(s.parts.map(part => part.text).join(''), s.text);
    }
});

test('highlights grapheme clusters without breaking a multi-codepoint emoji', () => {
    const { rows } = compareTexts('Hello 👩‍💻!', 'Hello 👨‍💻!');
    assert.deepEqual(rows[0].left.parts, [{ text: 'Hello ', changed: false }, { text: '👩‍💻', changed: true }, { text: '!', changed: false }]);
    assert.deepEqual(rows[0].right.parts, [{ text: 'Hello ', changed: false }, { text: '👨‍💻', changed: true }, { text: '!', changed: false }]);
});

test('normalization options apply independently without changing displayed text', () => {
    const a = '  HELLO   world  ', b = 'hello world';
    assert.equal(compareTexts(a, b).rows[0].type, 'change');
    assert.equal(compareTexts(a, b, { ignoreCase: true }).rows[0].type, 'change');
    const row = compareTexts(a, b, { ignoreCase: true, ignoreWhitespace: true }).rows[0];
    assert.equal(row.type, 'equal');
    assert.equal(row.left.text, a);
    assert.equal(row.right.text, b);
});

test('ignored case and whitespace are not highlighted inside a genuinely changed line', () => {
    const { rows } = compareTexts('  Name   OLD  ', 'name new', { ignoreCase: true, ignoreWhitespace: true });
    assert.equal(rows[0].type, 'change');
    assert.deepEqual(rows[0].left.parts, [{ text: '  Name   ', changed: false }, { text: 'OLD', changed: true }, { text: '  ', changed: false }]);
    assert.deepEqual(rows[0].right.parts, [{ text: 'name ', changed: false }, { text: 'new', changed: true }]);
});

test('empty documents and trailing newline have distinct representations', () => {
    assert.equal(compareTexts('', '').rows.length, 0);
    const { rows } = compareTexts('word', 'word\n');
    assert.deepEqual(rows.map(row => row.type), ['equal', 'insert']);
    assert.equal(rows[1].right.text, '');
    assert.equal(rows[1].right.number, 2);
});

test('rejects oversized or computationally pathological input', () => {
    assert.throws(() => compareTexts('x'.repeat(500_001), ''), /超过/);
    assert.throws(() => compareTexts(Array.from({ length: 1500 }, (_, i) => 'a' + i).join('\n'), Array.from({ length: 1500 }, (_, i) => 'b' + i).join('\n')), /过于复杂/);
    assert.throws(() => compareTexts('a'.repeat(10001), 'b'.repeat(10001)), /过长/);
});
