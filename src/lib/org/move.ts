/// Moving headings among their siblings, and sorting them, as Org does:
///
/// - `org-move-subtree-up` / `-down` (M-↑, M-↓): a heading goes past the next
///   or previous one of its level with everything under it, trailing blank
///   lines included. It never leaves its parent.
/// - `org-move-item-up` / `-down`: the same for a list item. Numbers stay in
///   order, and blank lines between items stay where they are.
/// - `org-sort` (C-c ^): a heading's children, or the file's top headings, by
///   title, number, TODO state, priority or date. Equal ones keep their order.
///
/// - Dragging in the outline: a heading goes anywhere another could start,
///   at a level that fits there (`org-cut-subtree`, `org-paste-subtree`).
///
/// Text only changes places: each entry's own bytes stay as they are, except
/// that a last line without a newline gets one when something follows it, and
/// that headings gain or lose stars when their level changes.

import { owningHeadline, scanHeadline, subtreeEnd } from './headline';
import { outline, type OutlineHeading } from './outline';
import { shiftLevels } from './refile';
import { detectEol, inLiteralBlock, splitLines, type Change, type Line } from './text';
import { parseOrg, plainText } from './parse';
import { DEFAULT_KEYWORD_CONFIG, type KeywordConfig } from './types';

/** An edit that moves text about, and where things went. */
export interface Moved {
	changes: Change[];
	/** Where an offset in the old text (a heading's start) is in the new. */
	at: (offset: number) => number;
}

/** The heading before or after `h` that it can swap with: its level, under the same parent. */
function sibling(all: readonly OutlineHeading[], index: number, by: 1 | -1): number | null {
	const { level } = all[index]!;
	for (let i = index + by; i >= 0 && i < all.length; i += by) {
		if (all[i]!.level < level) return null;
		if (all[i]!.level === level) return i;
	}
	return null;
}

/**
 * Move the heading that `offset` is under one place up or down. `null` when
 * there's nothing to move past.
 */
export function moveSubtree(
	source: string,
	offset: number,
	by: 1 | -1,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Moved | null {
	const h = owningHeadline(source, offset, config);
	if (!h) return null;
	const all = outline(source);
	const index = all.findIndex((o) => o.pos === h.line.from);
	const other = index === -1 ? null : sibling(all, index, by);
	if (other === null) return null;
	const [first, second] = by === 1 ? [all[index]!, all[other]!] : [all[other]!, all[index]!];
	return reorder(source, first.pos, [second, first], second.end);
}

/** Put the entries (all of the text from `from` to `to`) in the order given. */
function reorder(
	source: string,
	from: number,
	entries: readonly { pos: number; end: number }[],
	to: number,
): Moved {
	const eol = detectEol(source);
	const starts = new Map<number, number>();
	let out = '';
	for (const e of entries) {
		starts.set(e.pos, from + out.length);
		const text = source.slice(e.pos, e.end);
		out += text.endsWith('\n') ? text : text + eol;
	}
	return {
		changes: out === source.slice(from, to) ? [] : [{ from, to, insert: out }],
		at: (offset) => {
			const e = entries.find((x) => offset >= x.pos && offset < x.end);
			return e ? starts.get(e.pos)! + offset - e.pos : offset;
		},
	};
}

// ------------------------------------------------------------ anywhere it fits

/** Somewhere a heading can go. */
export interface Place {
	/** Where it would start: at another heading, or the end of the last one. */
	at: number;
	/** The level it would have there. */
	level: number;
	/** The heading shown right before it there, if any. */
	after: number | null;
}

/**
 * Where the heading at `pos` can go as a level `level` one, in order, the
 * place it's in included. It never lands between a heading and that heading's
 * children in a way that would take them over: a top heading goes between top
 * headings, whatever is under them. Where it would be more than one level
 * below the heading before it, it goes just below that one instead.
 *
 * `root` keeps it under one heading (a note that is a heading); `shown` leaves
 * out places inside what's folded.
 */
export function placesFor(
	source: string,
	pos: number,
	level: number,
	root: number | null = null,
	shown: (pos: number) => boolean = () => true,
): Place[] {
	const all = outline(source);
	const top = root === null ? null : all.find((h) => h.pos === root);
	const base = (top?.level ?? 0) + 1;
	const from = top ? top.pos + 1 : 0;
	const to = top?.end ?? source.length;
	const tree = all.find((h) => h.pos === pos);
	if (!tree || pos < from || pos >= to) return [];
	const rows = all.filter((h) => h.pos >= from && h.pos < to && shown(h.pos));
	const others = rows.filter((h) => h.pos < tree.pos || h.pos >= tree.end);
	const out: Place[] = [];
	for (let i = 0; i <= others.length; i += 1) {
		const before = others[i - 1];
		const next = others[i];
		const least = next?.level ?? base;
		const most = Math.max(least, before ? before.level + 1 : base);
		if (level < least) continue;
		// Right before or after itself is where it is.
		const here = !next || next.pos >= tree.end ? !before || before.pos < tree.pos : false;
		out.push({
			at: here ? tree.pos : (next?.pos ?? to),
			level: Math.min(level, most),
			after: before?.pos ?? null,
		});
	}
	return out;
}

/** Its level one in (under the heading before it), or `null` when there's none to go under. */
export function placeInward(
	source: string,
	pos: number,
	root: number | null = null,
): { at: number; level: number } | null {
	const all = outline(source);
	const i = all.findIndex((h) => h.pos === pos);
	const h = all[i];
	const before = all[i - 1];
	if (!h || !before || before.pos === root || before.level < h.level) return null;
	return { at: h.pos, level: h.level + 1 };
}

/** Out of the heading it's under, to right after that one; `null` at the top. */
export function placeOutward(
	source: string,
	pos: number,
	root: number | null = null,
): { at: number; level: number } | null {
	const all = outline(source);
	const h = all.find((o) => o.pos === pos);
	const parent = h && h.parent !== null ? all[h.parent]! : null;
	if (!parent || parent.pos === root) return null;
	return { at: parent.end, level: parent.level };
}

/**
 * Put the heading at `pos`, with everything under it, where another starts
 * (or one ends), at `level`. `null` when that's inside itself.
 */
export function placeSubtree(
	source: string,
	pos: number,
	at: number,
	level: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Moved | null {
	const h = owningHeadline(source, pos, config);
	const tree = h && outline(source).find((o) => o.pos === h.line.from);
	if (!tree || (at > tree.pos && at < tree.end)) return null;
	const eol = detectEol(source);
	const whole = (text: string) => (!text || text.endsWith('\n') ? text : text + eol);
	const own = source.slice(tree.pos, tree.end);
	const by = level - tree.level;
	const shifted = shiftLevels(own, by);
	const down = at >= tree.end;
	const [from, to] = down ? [tree.pos, at] : [at, tree.end];
	const passed = down ? source.slice(tree.end, at) : source.slice(at, tree.pos);
	const insert = down
		? passed
			? whole(passed) + whole(shifted)
			: shifted
		: passed
			? whole(shifted) + whole(passed)
			: shifted;
	const start = down ? from + whole(passed).length : from;
	return {
		changes: insert === source.slice(from, to) ? [] : [{ from, to, insert }],
		at: (offset) => {
			if (offset >= tree.pos && offset < tree.end)
				return start + shiftLevels(own.slice(0, offset - tree.pos), by).length;
			if (offset < from || offset >= to)
				return offset + (offset >= to ? insert.length - (to - from) : 0);
			return down ? offset - tree.end + from : offset + whole(shifted).length;
		},
	};
}

// ---------------------------------------------------------------- list items

const ITEM = /^([ \t]*)([-+]|\*(?<=[ \t]\*)|\d+[.)]|[A-Za-z][.)])(?=[ \t]|$)/;
const isBlank = (line: Line | undefined) => !line || !line.text.trim();
const columns = (space: string) => {
	let n = 0;
	for (const c of space) n = c === '\t' ? n + 8 - (n % 8) : n + 1;
	return n;
};
const indentOf = (line: Line) => columns(/^[ \t]*/.exec(line.text)![0]);
const itemOn = (line: Line | undefined) =>
	line && !inLiteralBlock(line) ? ITEM.exec(line.text) : null;

/** The last line of the item at `at`: what's indented under it, over single blank lines. */
function itemLast(lines: readonly Line[], at: number): number {
	const indent = indentOf(lines[at]!);
	let last = at;
	for (let i = at + 1; i < lines.length; i += 1) {
		const line = lines[i]!;
		if (isBlank(line)) {
			// Two blank lines end a list.
			if (isBlank(lines[i + 1])) break;
			continue;
		}
		if (indentOf(line) <= indent && !line.block) break;
		last = i;
	}
	return last;
}

/** The item before or after the one at `at`, in the same list. */
function siblingItem(lines: readonly Line[], at: number, by: 1 | -1): number | null {
	const indent = indentOf(lines[at]!);
	if (by === 1) {
		let next = itemLast(lines, at) + 1;
		if (isBlank(lines[next])) next += 1;
		return itemOn(lines[next]) && indentOf(lines[next]!) === indent ? next : null;
	}
	for (let i = at - 1; i >= 0; i -= 1) {
		const line = lines[i]!;
		if (isBlank(line)) {
			if (isBlank(lines[i - 1])) return null;
			continue;
		}
		if (line.block || indentOf(line) > indent) continue;
		return itemOn(line) && indentOf(line) === indent ? i : null;
	}
	return null;
}

/** An item's lines with another bullet, what's under it staying lined up with its text. */
function withBullet(lines: readonly Line[], bullet: string): string {
	const m = ITEM.exec(lines[0]!.text)!;
	const by = bullet.length - m[2]!.length;
	return lines
		.map((line, i) => {
			const { text, eol } = line;
			if (i === 0) return m[1]! + bullet + text.slice(m[0].length) + eol;
			if (!text.trim() || !by) return text + eol;
			const lead = /^ */.exec(text)![0].length;
			return (by > 0 ? ' '.repeat(by) + text : text.slice(Math.min(-by, lead))) + eol;
		})
		.join('');
}

/**
 * Move the list item whose first line holds `offset` one place up or down,
 * with everything under it. `null` when it isn't on an item, or there's
 * nothing to move past in its list.
 */
export function moveListItem(source: string, offset: number, by: 1 | -1): Moved | null {
	const lines = splitLines(source);
	const line = lines.findLast((l) => l.from <= offset);
	if (!line || !itemOn(line)) return null;
	const other = siblingItem(lines, line.index, by);
	if (other === null) return null;
	const [a, b] = by === 1 ? [line.index, other] : [other, line.index];
	const [first, second] = [
		lines.slice(a, itemLast(lines, a) + 1),
		lines.slice(b, itemLast(lines, b) + 1),
	];
	const from = first[0]!.from;
	const to = second.at(-1)!.end;
	const bullets = [itemOn(first[0])![2]!, itemOn(second[0])![2]!] as const;
	const up = withBullet(second, bullets[0]);
	const between = source.slice(first.at(-1)!.end, second[0]!.from);
	const down = withBullet(first, bullets[1]);
	const eol = detectEol(source);
	const lead = (up.endsWith('\n') ? up : up + eol) + between;
	return {
		changes: [
			{
				from,
				to,
				// The last line of the file may have no newline: it still doesn't.
				insert: lead + (up.endsWith('\n') ? down : down.replace(/\r?\n$/, '')),
			},
		],
		at: (o) => {
			// The same place in the item's first line, its bullet's length aside.
			const at = (item: readonly Line[], start: number, grown: number) => {
				const column = Math.min(o, item[0]!.to) - item[0]!.from;
				const bullet = itemOn(item[0])![1]!.length;
				return start + (column <= bullet ? column : Math.max(bullet, column + grown));
			};
			const grown = bullets[1].length - bullets[0].length;
			if (o >= from && o < second[0]!.from) return at(first, from + lead.length, grown);
			if (o >= second[0]!.from && o <= to) return at(second, from, -grown);
			return o;
		},
	};
}

// ------------------------------------------------------------------- sorting

export type SortKey = 'title' | 'number' | 'todo' | 'priority' | 'time' | 'scheduled' | 'deadline';

export interface SortOptions {
	reverse?: boolean;
	config?: KeywordConfig;
	/** What a heading without the date counts as, as in Org: `YYYY-MM-DDTHH:MM`. */
	now: string;
}

const STAMP = /(\d{4}-\d{2}-\d{2})(?:[ \t]+[^\]+0-9>\r\n -]+)?(?:[ \t]+(\d{1,2}):(\d{2}))?/;
/** A timestamp's text as something that sorts by time. */
function instant(text: string): string | null {
	const m = STAMP.exec(text);
	return m ? `${m[1]}T${(m[2] ?? '00').padStart(2, '0')}:${m[3] ?? '00'}` : null;
}
const ACTIVE = /<\d{4}-\d{2}-\d{2}(?: [^\r\n]*?)?>/;
const EITHER = /[[<]\d{4}-\d{2}-\d{2}(?: [^\r\n]*?)?[\]>]/;

/** A title as it reads, without its markup (org-sort-remove-invisible). */
const plain = (title: string) =>
	/[*/_=~+[\\]/.test(title) ? plainText(parseOrg(title)).trim() : title;

/** A priority's place: A before B before C, 1 before 2 before 10. */
const priorityRank = (value: string) => (/^\d+$/.test(value) ? Number(value) : value.charCodeAt(0));

/**
 * Sort the headings directly under the one at `parent` (`null`: the file's
 * top headings). `null` when there's nothing to sort: fewer than two, or
 * levels so uneven that Org refuses as well.
 */
export function sortSubtrees(
	source: string,
	parent: number | null,
	key: SortKey,
	options: SortOptions,
): Moved | null {
	const config = options.config ?? DEFAULT_KEYWORD_CONFIG;
	const span = sortSpan(source, parent, config);
	if (!span) return null;
	const { entries } = span;
	const lines = splitLines(source);
	const lineAt = new Map(lines.map((l) => [l.from, l]));
	const collator = new Intl.Collator(undefined, { sensitivity: 'accent' });

	const keyOf = (e: { pos: number; bodyEnd: number }): string | number => {
		const h = scanHeadline(lineAt.get(e.pos)!, config)!;
		const own = source.slice(e.pos, e.bodyEnd);
		switch (key) {
			case 'title':
				return plain(h.title.value);
			case 'number':
				// string-to-number: what the title starts with, or 0.
				return Number(
					/^[ \t]*([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)/i.exec(plain(h.title.value))?.[1] ?? 0,
				);
			case 'todo': {
				// In the file's order: tasks to do, no state, then done ones from the last state back.
				const k = h.keyword?.value;
				if (!k) return 0;
				const done = config.doneKeywords.indexOf(k);
				return done === -1 ? config.todoKeywords.indexOf(k) - 1000 : 1000 - done;
			}
			case 'priority':
				return priorityRank(h.priority?.value ?? 'B');
			case 'time':
				return instant((ACTIVE.exec(own) ?? EITHER.exec(own))?.[0] ?? '') ?? options.now;
			case 'scheduled':
				return instant(/\bSCHEDULED: *<([^>]+)>/.exec(own)?.[1] ?? '') ?? options.now;
			case 'deadline':
				return instant(/\bDEADLINE: *<([^>]+)>/.exec(own)?.[1] ?? '') ?? options.now;
		}
	};
	const compare = (a: string | number, b: string | number) =>
		typeof a === 'number' && typeof b === 'number'
			? a - b
			: key === 'title'
				? collator.compare(String(a), String(b))
				: a < b
					? -1
					: a > b
						? 1
						: 0;
	const sign = options.reverse ? -1 : 1;
	const sorted = entries
		.map((e) => ({ e, key: keyOf(e) }))
		.sort((a, b) => sign * compare(a.key, b.key))
		.map((x) => x.e);
	return reorder(source, entries[0]!.pos, sorted, span.to);
}

/** The headings to sort, each with the text it takes along, and where the last one ends. */
function sortSpan(
	source: string,
	parent: number | null,
	config: KeywordConfig,
): { entries: { pos: number; end: number; bodyEnd: number }[]; to: number } | null {
	const lines = splitLines(source);
	const h = parent === null ? null : owningHeadline(source, parent, config, lines);
	if (parent !== null && !h) return null;
	const from = h ? h.line.end : 0;
	let to = h ? subtreeEnd(lines, h) : source.length;
	if (h) {
		// One blank line at the end goes with the last entry; any others stay put.
		const last = lines.findLastIndex((l) => l.from < to && l.from >= from && /\S/.test(l.text));
		const after = lines[last + 1];
		if (after && after.from < to) to = after.end;
	}
	const inside = outline(source).filter((o) => o.pos >= from && o.pos < to);
	const level = inside[0]?.level;
	if (level === undefined || inside.some((o) => o.level < level)) return null;
	const tops = inside.filter((o) => o.level === level);
	if (tops.length < 2) return null;
	return {
		entries: tops.map((o) => ({
			pos: o.pos,
			end: Math.min(o.end, to),
			bodyEnd: Math.min(o.bodyEnd, to),
		})),
		to,
	};
}

/** Whether there are headings under this one (`null`: at the top of the file) to sort. */
export const canSort = (
	source: string,
	parent: number | null,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): boolean => sortSpan(source, parent, config) !== null;

/** A heading's place among those it can move past: 1 is the first of `of`. */
export function placeOf(source: string, offset: number): { place: number; of: number } | null {
	const all = outline(source);
	const index = all.findIndex((o) => o.pos === offset);
	if (index === -1) return null;
	const count = (by: 1 | -1) => {
		let n = 0;
		for (let i = sibling(all, index, by); i !== null; i = sibling(all, i, by)) n += 1;
		return n;
	};
	const before = count(-1);
	return { place: before + 1, of: before + 1 + count(1) };
}
