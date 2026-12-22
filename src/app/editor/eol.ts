/// Line endings in the source editor. CodeMirror keeps text with `\n` only, so
/// the file's own endings (CRLF from Windows, or a mix) are put back when its
/// text is saved, and offsets are converted between the file and the editor.

import { diffIndices } from 'node-diff3';

const EOL = /\r\n?|\n/g;

/** The text as the editor holds it: every line ends in `\n`. */
export const editorText = (source: string) =>
	source.includes('\r') ? source.replace(EOL, '\n') : source;

/** An offset into the file, as an offset into the editor's text. */
export function toEditor(source: string, pos: number): number {
	if (!source.includes('\r')) return pos;
	// Between a CR and its LF counts as the end of the line.
	const at = source[pos] === '\n' && source[pos - 1] === '\r' ? pos - 1 : pos;
	return editorText(source.slice(0, at)).length;
}

/** An offset into the editor's text, as an offset into the file it shows. */
export function toSource(source: string, pos: number): number {
	if (!source.includes('\r')) return pos;
	let extra = 0;
	for (const m of source.matchAll(/\r\n/g)) {
		if (m.index - extra >= pos) break;
		extra += 1;
	}
	return pos + extra;
}

/**
 * The editor's text with the file's line endings back: lines still there keep
 * their own, and new ones take the ending of the line before.
 */
export function withEol(source: string, text: string): string {
	if (!source.includes('\r')) return text;
	const eols = source.match(EOL)!;
	const lines = text.split('\n');
	if (eols.every((e) => e === eols[0])) return lines.join(eols[0]);
	const before = editorText(source).split('\n');
	const ends: (string | undefined)[] = new Array<string | undefined>(lines.length);
	let a = 0;
	let b = 0;
	const keep = (upTo: number) => {
		while (a < upTo) ends[b++] = eols[a++];
	};
	for (const { buffer1, buffer2 } of diffIndices(before, lines)) {
		keep(buffer1[0]);
		// Edited lines keep their endings, one for one.
		const [was, now] = [buffer1[1], buffer2[1]];
		for (let i = 0; i < Math.min(was, now); i += 1) ends[b + i] = eols[a + i];
		a += was;
		b += now;
	}
	keep(before.length);
	let out = '';
	let last = eols[0]!;
	for (let i = 0; i < lines.length; i += 1) {
		out += lines[i]!;
		if (i < lines.length - 1) out += last = ends[i] ?? last;
	}
	return out;
}
