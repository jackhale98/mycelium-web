/// The text of one entry: what's written under a heading, after its planning
/// line, drawers, clock lines and state notes, and before the next heading.
/// Read as the reader sees it (without the indentation the whole entry has),
/// and written back as the smallest change to the lines that differ.

import { headlineAt, lineLevel, type HeadlineScan } from './headline';
import { entryEnd } from './log';
import { findPlanning } from './planning';
import { findPropertyDrawer } from './properties';
import { splitLines, type Change, type Line } from './text';
import { DEFAULT_KEYWORD_CONFIG, type KeywordConfig, type Span } from './types';

const DRAWER_RE = /^[ \t]*:([\w-]+):[ \t]*$/;
const DRAWER_END_RE = /^[ \t]*:END:[ \t]*$/i;
const CLOCK_RE = /^[ \t]*CLOCK:/;
/** A note org logs in the entry itself: `- State "DONE" from "TODO" [2026-10-20 Tue 09:00]`. */
const STATE_NOTE_RE = /^[ \t]*- State "[^"\n]*"[ \t]+from\b/;
/** Drawers org writes its own records to. */
const LOG_DRAWERS = new Set(['LOGBOOK', 'CLOCK', 'CLOCKING']);

interface EntryLines {
	/** The entry's last line of planning, drawers and records (or its heading). */
	meta: Line;
	/** The text's lines, from the first with something on it to the last. */
	body: Line[];
	/** The leading whitespace every line of it has. */
	indent: string;
}

const blank = (line: Line) => line.text.trim() === '';

function entryLines(
	source: string,
	offset: number,
	config: KeywordConfig,
	logDrawer: string | null,
): EntryLines | null {
	const lines = splitLines(source);
	const h: HeadlineScan | null = headlineAt(source, offset, config, lines);
	if (!h || h.line.from !== offset) return null;
	const end = entryEnd(lines, h);
	const inEntry = (i: number) => i < lines.length && lines[i]!.from < end;
	const props = findPropertyDrawer(source, h.line.from, config, lines);
	let meta = props?.end ?? findPlanning(lines, h)?.line ?? h.line;
	for (let i = meta.index + 1; inEntry(i); i += 1) {
		const line = lines[i]!;
		if (blank(line)) continue;
		const name = DRAWER_RE.exec(line.text)?.[1]?.toUpperCase();
		if (name && (LOG_DRAWERS.has(name) || name === logDrawer?.toUpperCase())) {
			let close = i + 1;
			while (inEntry(close) && !DRAWER_END_RE.test(lines[close]!.text)) close += 1;
			if (!inEntry(close)) break; // never closed: only text
			i = close;
		} else if (STATE_NOTE_RE.test(line.text)) {
			// Its note, if any, is indented under it.
			while (
				inEntry(i + 1) &&
				/^[ \t]+\S/.test(lines[i + 1]!.text) &&
				!DRAWER_RE.test(lines[i + 1]!.text)
			)
				i += 1;
		} else if (!CLOCK_RE.test(line.text)) break;
		meta = lines[i]!;
	}
	const rest: Line[] = [];
	for (let i = meta.index + 1; inEntry(i); i += 1) rest.push(lines[i]!);
	while (rest.length && blank(rest[0]!)) rest.shift();
	while (rest.length && blank(rest.at(-1)!)) rest.pop();
	let indent: string | null = null;
	for (const line of rest) {
		if (blank(line)) continue;
		const own = /^[ \t]*/.exec(line.text)![0];
		if (indent === null) indent = own;
		else {
			let n = 0;
			while (n < indent.length && indent[n] === own[n]) n += 1;
			indent = indent.slice(0, n);
		}
	}
	// With no text yet, new text goes in line with what org wrote above it.
	indent ??= meta === h.line ? '' : /^[ \t]*/.exec(meta.text)![0];
	return { meta, body: rest, indent };
}

const shown = (line: Line, indent: string) =>
	line.text.startsWith(indent) ? line.text.slice(indent.length) : blank(line) ? '' : line.text;

/** The entry's text, lines joined with `\n`; `''` when it has none, null if there's no such heading. */
export function getEntryText(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	logDrawer: string | null = null,
): string | null {
	const entry = entryLines(source, offset, config, logDrawer);
	return entry && entry.body.map((l) => shown(l, entry.indent)).join('\n');
}

/** Where the entry's text is in the file, or null when it has none. */
export function entryTextSpan(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	logDrawer: string | null = null,
): Span | null {
	const body = entryLines(source, offset, config, logDrawer)?.body;
	return body?.length ? { from: body[0]!.from, to: body.at(-1)!.to } : null;
}

/**
 * Replace the entry's text. Lines that stay keep their bytes. A line that would
 * start a new heading (`* like this`) gets a space before it, which org reads as
 * the list item it was meant to be.
 */
export function setEntryText(
	source: string,
	offset: number,
	text: string,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	logDrawer: string | null = null,
): Change[] {
	const entry = entryLines(source, offset, config, logDrawer);
	if (!entry) return [];
	const { meta, body, indent } = entry;
	const eol = body[0]?.eol || meta.eol || (source.includes('\r\n') ? '\r\n' : '\n');
	const next = text
		.replace(/\r\n?/g, '\n')
		.replace(/^(?:[ \t]*\n)+/, '')
		.trimEnd();
	const typed = next ? next.split('\n').map((l) => (l.trim() ? indent + l : '')) : [];
	// Headings as org would read these lines, so stars in a source block stay.
	const lines = splitLines(typed.join('\n'));
	const after = typed.map((l, i) => (lineLevel(lines[i]!) > 0 ? ` ${l}` : l));

	if (!body.length) {
		if (!after.length) return [];
		const block = after.join(eol);
		return meta.eol
			? [{ from: meta.end, to: meta.end, insert: block + eol }]
			: [{ from: meta.end, to: meta.end, insert: eol + block }];
	}
	if (!after.length) {
		// All of it goes, with the line it ended on.
		return [{ from: body[0]!.from, to: body.at(-1)!.end, insert: '' }];
	}
	const same = (was: Line, now: string) =>
		was.text === now || (blank(was) && !now) || shown(was, indent) === now.slice(indent.length);
	let head = 0;
	while (head < body.length && head < after.length && same(body[head]!, after[head]!)) head += 1;
	let tail = 0;
	while (
		tail < body.length - head &&
		tail < after.length - head &&
		same(body[body.length - 1 - tail]!, after[after.length - 1 - tail]!)
	)
		tail += 1;
	const gone = body.slice(head, body.length - tail);
	const come = after.slice(head, after.length - tail);
	if (!gone.length && !come.length) return [];
	if (gone.length && come.length)
		return [{ from: gone[0]!.from, to: gone.at(-1)!.to, insert: come.join(eol) }];
	if (come.length) {
		// New lines: before the first line kept after them, else after the last one.
		const below = body[head];
		if (below) return [{ from: below.from, to: below.from, insert: come.join(eol) + eol }];
		const at = body.at(-1)!.to;
		return [{ from: at, to: at, insert: eol + come.join(eol) }];
	}
	// Lines taken out, each with one line ending: its own, or (at the end) the one before.
	if (tail) return [{ from: gone[0]!.from, to: gone.at(-1)!.end, insert: '' }];
	return [{ from: body[head - 1]!.to, to: gone.at(-1)!.to, insert: '' }];
}

/** Checklist items in an entry's text (`- [X]`), ticked and in all; null when it has none. */
export function checklistOf(text: string): { done: number; total: number } | null {
	let done = 0;
	let total = 0;
	for (const m of text.matchAll(
		/^[ \t]*(?:[-+]|[ \t]\*|\d+[.)])[ \t]+(?:\[@\d+\][ \t]+)?\[([ xX-])\](?=[ \t]|$)/gm,
	)) {
		total += 1;
		if (m[1] !== ' ' && m[1] !== '-') done += 1;
	}
	return total ? { done, total } : null;
}
