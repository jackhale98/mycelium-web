import { describe, expect, it } from 'vitest';
import { editorText, toEditor, toSource, withEol } from './eol';

const type = (source: string, edit: (text: string) => string) =>
	withEol(source, edit(editorText(source)));

describe('line endings in the editor', () => {
	it('leaves LF files alone', () => {
		expect(type('a\nb\n', (t) => t + 'c')).toBe('a\nb\nc');
	});

	it('keeps CRLF when one line changes', () => {
		expect(type('* A\r\ntext\r\n', (t) => t.replace('text', 'more\ntext'))).toBe(
			'* A\r\nmore\r\ntext\r\n',
		);
	});

	it('keeps each line’s own ending in a mixed file', () => {
		const source = 'one\r\ntwo\nthree\r\nfour\nfive';
		expect(type(source, (t) => t)).toBe(source);
		expect(type(source, (t) => t.replace('one', 'ONE').replace('four', 'FOUR'))).toBe(
			'ONE\r\ntwo\nthree\r\nFOUR\nfive',
		);
		expect(type(source, (t) => t.replace('two\n', ''))).toBe('one\r\nthree\r\nfour\nfive');
		expect(type(source, (t) => t.replace('three\n', 'three\nnew\n'))).toBe(
			'one\r\ntwo\nthree\r\nnew\r\nfour\nfive',
		);
	});

	it('keeps a lone CR and a missing final newline', () => {
		const source = 'one\rtwo\r\nthree';
		expect(type(source, (t) => t + '!')).toBe(source + '!');
	});

	it('survives random edits: untouched lines keep their endings', () => {
		let seed = 7;
		const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
		for (let round = 0; round < 300; round += 1) {
			let source = '';
			for (let i = 0; i < 12; i += 1) source += `line ${i}${['\n', '\r\n'][rnd(2)]}`;
			const at = rnd(12);
			const edited = type(source, (t) => t.replace(`line ${at}\n`, `line ${at} x\n`));
			expect(edited).toBe(source.replace(new RegExp(`line ${at}(?=\\r?\\n)`), `line ${at} x`));
			const text = editorText(source) + 'tail\nend';
			expect(editorText(withEol(source, text))).toBe(text);
		}
	});

	it('converts offsets both ways', () => {
		const source = 'ab\r\ncd\nef\r\n* H\r\n';
		const text = editorText(source);
		for (const word of ['ab', 'cd', 'ef', '* H']) {
			expect(toEditor(source, source.indexOf(word))).toBe(text.indexOf(word));
			expect(toSource(source, text.indexOf(word))).toBe(source.indexOf(word));
		}
		expect(toEditor(source, 3)).toBe(2);
		expect(toSource(source, 2)).toBe(2);
		expect(toEditor(source, source.length)).toBe(text.length);
		expect(toSource(source, text.length)).toBe(source.length);
	});
});
