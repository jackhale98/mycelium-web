/// Lists in a plain text area, for the notes in a task's sheet: Enter carries
/// the list on, as the source editor does, and a button turns the line into an
/// item (or back).

export interface TextEdit {
	from: number;
	to: number;
	insert: string;
	/** Where the cursor goes. */
	at: number;
}

const ITEM = /^([ \t]*)([-+]|\d+([.)]))[ \t]+(\[[ xX-]\][ \t]+)?/;

/** What Enter does at `pos` in a list item: a new item, or out of the list from an empty one. */
export function enterInList(text: string, pos: number): TextEdit | null {
	const from = text.lastIndexOf('\n', pos - 1) + 1;
	const m = ITEM.exec(text.slice(from, pos));
	if (!m) return null;
	const end = text.indexOf('\n', pos);
	if (!text.slice(from + m[0].length, end === -1 ? undefined : end).trim())
		return { from, to: from + m[0].length, insert: '', at: from };
	const bullet = m[3] ? `${Number.parseInt(m[2]!, 10) + 1}${m[3]}` : m[2]!;
	const insert = `\n${m[1]}${bullet} ${m[4] ? '[ ] ' : ''}`;
	return { from: pos, to: pos, insert, at: pos + insert.length };
}

/** Make the line at `pos` a list item (with a checkbox or without), or plain again. */
export function toggleItem(text: string, pos: number, checkbox: boolean): TextEdit {
	const from = text.lastIndexOf('\n', pos - 1) + 1;
	const next = text.indexOf('\n', pos);
	const line = text.slice(from, next === -1 ? undefined : next);
	const m = ITEM.exec(line);
	const indent = m?.[1] ?? /^[ \t]*/.exec(line)![0];
	const old = m?.[0].length ?? indent.length;
	const insert =
		m && !!m[4] === checkbox
			? indent
			: `${indent}${m?.[2] ?? '-'} ${checkbox ? (m?.[4]?.trimEnd() ?? '[ ]') + ' ' : ''}`;
	return {
		from,
		to: from + old,
		insert,
		at: Math.max(from + insert.length, pos + insert.length - old),
	};
}
