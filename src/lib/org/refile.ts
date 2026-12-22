/// Moving subtrees: refile (`org-refile`) and archive (`org-archive-subtree`).
///
/// - A subtree is its heading through the end of its subtree, trailing blank
///   lines included (`org-end-of-subtree t t`).
/// - Pasting shifts every heading by the same amount so the top lands at the
///   new level (`org-paste-subtree`), and the text always ends with a newline.
/// - Refile makes it the last child of the target heading (target level + 1;
///   `org-reverse-note-order` is nil), or a top-level tree at the end of a file.
/// - Archive finds the location (`ARCHIVE` property, inherited; `#+ARCHIVE:`;
///   default `%s_archive::`; `datetree/` files by the day it was closed), appends the tree there (under the location's
///   heading, created if missing, after a blank line), adds the
///   `ARCHIVE_TIME/FILE/OLPATH/CATEGORY/TODO/ITAGS` properties (empty ones
///   left out), keeps the TODO state (`org-archive-mark-done` is nil), cuts
///   the original, and recounts the parent's statistics cookie.

import { clockStamp, type ClockTime } from './clock';
import { lineLevel, owningHeadline, setHeadlineTags, subtreeEnd } from './headline';
import { getFileKeyword } from './keywords';
import { getPlanning } from './planning';
import { getProperties, setProperty } from './properties';
import { parentHeading, updateTodoCookies } from './statistics';
import { applyChanges, escapeRegExp, inLiteralBlock, splitLines, type Change } from './text';
import { DEFAULT_KEYWORD_CONFIG, type KeywordConfig } from './types';

export interface Subtree {
	from: number;
	to: number;
	text: string;
	level: number;
}

/** The subtree at `offset` (its heading through its end, trailing blank lines included). */
export function subtreeAt(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Subtree | null {
	const lines = splitLines(source);
	const h = owningHeadline(source, offset, config, lines);
	if (!h) return null;
	const to = subtreeEnd(lines, h);
	return { from: h.line.from, to, text: source.slice(h.line.from, to), level: h.level };
}

/** Remove the subtree at `offset` (its heading, everything under it and its trailing blank lines). */
export function deleteSubtree(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Change[] {
	const tree = subtreeAt(source, offset, config);
	return tree ? [{ from: tree.from, to: tree.to, insert: '' }] : [];
}

/** Shift every heading in a subtree's text by `delta` levels (never above level 1). */
export function shiftLevels(text: string, delta: number): string {
	if (delta === 0) return text;
	return splitLines(text)
		.map((line) => {
			const level = lineLevel(line);
			const whole = text.slice(line.from, line.end);
			return level ? '*'.repeat(Math.max(1, level + delta)) + whole.slice(level) : whole;
		})
		.join('');
}

const eolOf = (source: string) => (source.includes('\r\n') ? '\r\n' : '\n');

/** Text ready to insert at `at` in `source`: shifted to `level`, starting on its own line, ending with a newline. */
function pasteText(source: string, at: number, tree: Subtree, level: number): string {
	const eol = eolOf(source);
	let text = shiftLevels(tree.text, level - tree.level).replace(/[ \t\r\n]*$/, '') + eol;
	if (at > 0 && source[at - 1] !== '\n') text = eol + text;
	return text;
}

/**
 * Where a refiled tree goes in the target file: the end of the target
 * heading's subtree, or the end of the file (`targetHeading` null).
 */
function refilePoint(
	target: string,
	targetHeading: number | null,
	config: KeywordConfig,
): { at: number; level: number } | null {
	if (targetHeading === null) return { at: target.length, level: 1 };
	const lines = splitLines(target);
	const h = owningHeadline(target, targetHeading, config, lines);
	if (!h) return null;
	return { at: subtreeEnd(lines, h), level: h.level + 1 };
}

/** Refile within one file. `null` when the target is inside the tree itself. */
export function refileWithin(
	source: string,
	offset: number,
	targetHeading: number | null,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Change[] | null {
	const tree = subtreeAt(source, offset, config);
	const point = tree && refilePoint(source, targetHeading, config);
	if (!tree || !point) return null;
	if (targetHeading !== null && targetHeading >= tree.from && targetHeading < tree.to) return null;
	if (point.at > tree.from && point.at < tree.to) return null;
	return [
		{ from: point.at, to: point.at, insert: pasteText(source, point.at, tree, point.level) },
		{ from: tree.from, to: tree.to, insert: '' },
	];
}

/** Refile into another file: the changes for each side. */
export function refileAcross(
	source: string,
	offset: number,
	target: string,
	targetHeading: number | null,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	targetConfig: KeywordConfig = config,
): { source: Change[]; target: Change[] } | null {
	const tree = subtreeAt(source, offset, config);
	const point = tree && refilePoint(target, targetHeading, targetConfig);
	if (!tree || !point) return null;
	return {
		source: [{ from: tree.from, to: tree.to, insert: '' }],
		target: [
			{ from: point.at, to: point.at, insert: pasteText(target, point.at, tree, point.level) },
		],
	};
}

// ------------------------------------------------------------------ archive

/** `org-archive-location`'s default. */
export const ARCHIVE_LOCATION = '%s_archive::';

/**
 * Where the entry at `offset` archives to: a vault path (`null`: this file)
 * and a heading (`null`: top level at the end of the file). The `ARCHIVE`
 * property (inherited, file-level drawer included) beats `#+ARCHIVE:`.
 */
export function archiveLocation(
	source: string,
	offset: number,
	filePath: string,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): { file: string | null; heading: string | null } {
	const lines = splitLines(source);
	let location: string | null = null;
	let h = owningHeadline(source, offset, config, lines);
	while (h && location === null) {
		location = getProperties(source, h.line.from, config)['ARCHIVE'] ?? null;
		const up = parentHeading(source, h.line.from, config);
		h = up === null ? null : owningHeadline(source, up, config, lines);
	}
	location ??= getProperties(source, null, config)['ARCHIVE'] ?? null;
	location ??= getFileKeyword(source, 'ARCHIVE');
	location ??= ARCHIVE_LOCATION;
	const at = location.indexOf('::');
	const name = filePath.split('/').pop()!;
	const fileFmt = (at === -1 ? location : location.slice(0, at)).trim();
	const headingFmt = (at === -1 ? '' : location.slice(at + 2)).trim();
	let file: string | null = null;
	if (fileFmt) {
		const f = fileFmt.replaceAll('%s', name);
		const dir = filePath.split('/').slice(0, -1);
		const parts = f.startsWith('/') || f.startsWith('~') ? f.split('/').slice(-1) : f.split('/');
		for (const part of parts) {
			if (part === '..') dir.pop();
			else if (part && part !== '.') dir.push(part);
		}
		file = dir.join('/');
		if (file === filePath) file = null;
	}
	return { file, heading: headingFmt ? headingFmt.replaceAll('%s', name) : null };
}

export interface ArchiveContext {
	/** When archiving (`ARCHIVE_TIME`). */
	now: ClockTime;
	/** The source file as recorded in `ARCHIVE_FILE`. */
	file: string;
	/** `ARCHIVE_CATEGORY` (org-get-category). */
	category: string;
	/** Tags inherited from ancestors and `#+FILETAGS` (`ARCHIVE_ITAGS`). */
	inheritedTags: string[];
}

/** Add the context properties to the tree's top heading (`org-archive-save-context-info`). */
function withContext(
	text: string,
	tree: Subtree,
	olpath: string,
	todo: string | null,
	ctx: ArchiveContext,
	infile: boolean,
	config: KeywordConfig,
): string {
	let out = text;
	// Inherited tags join the heading when archiving within the same file ('infile).
	if (infile && ctx.inheritedTags.length) {
		const h = owningHeadline(out, 0, config);
		const own = h?.tags?.values ?? [];
		const all = [...ctx.inheritedTags.filter((t) => !own.includes(t)), ...own];
		out = applyChanges(out, setHeadlineTags(out, 0, all, config));
	}
	const stamp = clockStamp(ctx.now).slice(1, -1);
	const props: [string, string][] = [
		['ARCHIVE_TIME', stamp],
		['ARCHIVE_FILE', ctx.file],
		['ARCHIVE_OLPATH', olpath],
		['ARCHIVE_CATEGORY', ctx.category],
		['ARCHIVE_TODO', todo ?? ''],
		['ARCHIVE_ITAGS', ctx.inheritedTags.join(' ')],
	];
	for (const [key, value] of props)
		if (value.trim()) out = applyChanges(out, setProperty(out, 0, key, value, config));
	void tree;
	return out;
}

interface ArchivePoint {
	/** The text with room made (and the location's headings created). */
	text: string;
	at: number;
	level: number;
	/** Where the location's heading is in `text` (`null`: the file's end is the location). */
	heading: number | null;
	/** Where an offset in the original text is now. */
	moved: (offset: number) => number;
}

/** A heading of the archive's location: its line as created, and how an existing one is known. */
interface ArchiveStep {
	line: string;
	level: number;
	matches: RegExp;
	/** Headings kept in date order: what this one sorts by, read from its title. */
	date?: string;
}

const TAGS_END = '(?:[ \\t]+:(?:[\\p{L}\\p{N}_@#%]+:)+)?[ \\t]*$';

/**
 * The headings a location leads through. `datetree/` stands for the year,
 * month and day the task was closed (`* 2026`, `** 2026-12 December`, `***
 * 2026-12-22 Tuesday`), and what follows it for a heading under the day.
 */
function archiveSteps(location: string, day: string): ArchiveStep[] {
	const step = (line: string): ArchiveStep => ({
		line,
		level: /^\*+/.exec(line)?.[0].length ?? 0,
		matches: new RegExp(`^${escapeRegExp(line)}${TAGS_END}`, 'u'),
	});
	const tree = /^datetree\/(\**)[ \t]*(.*)$/.exec(location);
	if (!tree) return [step(location)];
	const date = new Date(`${day}T12:00:00Z`);
	const name = (part: 'month' | 'weekday') =>
		date.toLocaleDateString('en-US', { [part]: 'long', timeZone: 'UTC' });
	const dated = (key: string, words: string): ArchiveStep => {
		const level = key.split('-').length;
		return {
			line: `${'*'.repeat(level)} ${key}${words}`,
			level,
			// The day's name may be written in another language.
			matches: new RegExp(`^\\*{${level}}[ \\t]+${key}(?:[ \\t]+[^ \\t:]+)?${TAGS_END}`, 'u'),
			date: key,
		};
	};
	return [
		dated(day.slice(0, 4), ''),
		dated(day.slice(0, 7), ` ${name('month')}`),
		dated(day, ` ${name('weekday')}`),
		...(tree[2] ? [step(`${'*'.repeat(3 + Math.max(1, tree[1]!.length))} ${tree[2]}`)] : []),
	];
}

/** Where to paste in an archive file's text, after making sure the heading exists. */
function archivePoint(text: string, heading: string | null, day: string): ArchivePoint {
	const eol = eolOf(text);
	let body = text;
	const moves: { to: number; by: number }[] = [];
	const splice = (from: number, to: number, insert: string) => {
		body = body.slice(0, from) + insert + body.slice(to);
		moves.push({ to, by: insert.length - (to - from) });
	};
	const moved = (offset: number) => moves.reduce((o, m) => (o >= m.to ? o + m.by : o), offset);
	if (!heading) {
		// org-archive-subtree: go to the end of the file and insert one newline.
		splice(body.length, body.length, eol);
		return { text: body, at: body.length, level: 0, heading: null, moved };
	}
	const steps = archiveSteps(heading, day);
	// Each heading is looked for (or created) inside the one before it.
	let from = 0;
	let end = body.length;
	let found = 0;
	for (const step of steps) {
		const inside = () => splitLines(body).filter((l) => l.from >= from && l.from < end);
		const find = () => inside().find((l) => !inLiteralBlock(l) && step.matches.test(l.text));
		let line = find();
		if (!line) {
			const later = step.date
				? inside().find((l) => {
						const key = lineLevel(l) === step.level && /^\*+[ \t]+(\d{4}[-\d]*)/.exec(l.text);
						return key && key[1]! > step.date!;
					})
				: undefined;
			const at = later?.from ?? end;
			const lead = at > 0 && body[at - 1] !== '\n' ? eol : '';
			// A heading of its own goes after a blank line; dates follow one another.
			const made = `${lead}${step.date || steps.length > 1 ? '' : eol}${step.line}${eol}`;
			splice(at, at, made);
			end += made.length;
			line = find()!;
		}
		found = line.from;
		from = line.end;
		const next = inside().find((l) => lineLevel(l) > 0 && lineLevel(l) <= step.level);
		if (next) end = next.from;
	}
	// The end of the heading's subtree, then exactly one blank line before the paste.
	let back = end;
	while (back > 0 && /[ \t\r\n]/.test(body[back - 1]!)) back -= 1;
	splice(back, end, eol + eol);
	return {
		text: body,
		at: back + eol.length * 2,
		level: steps.at(-1)!.level + 1,
		heading: found,
		moved,
	};
}

export interface ArchiveResult {
	/** Changes to the source file (the tree cut, the parent's cookie recounted). */
	source: Change[];
	/** The archive file (`null`: the same file, and `source` holds everything). */
	archivePath: string | null;
	/** The archive file's new text (for another file). */
	archiveText: string | null;
}

/**
 * Archive the subtree at `offset`. `archive` is the archive file's current
 * text (`null` if it doesn't exist yet); ignored for same-file locations.
 */
export function archiveSubtree(
	source: string,
	offset: number,
	filePath: string,
	ctx: ArchiveContext,
	archive: string | null,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): ArchiveResult | null {
	const tree = subtreeAt(source, offset, config);
	if (!tree) return null;
	const lines = splitLines(source);
	const h = owningHeadline(source, offset, config, lines)!;
	const olp: string[] = [];
	for (
		let up = parentHeading(source, h.line.from, config);
		up !== null;
		up = parentHeading(source, up, config)
	)
		olp.unshift(owningHeadline(source, up, config, lines)!.title.value);
	const location = archiveLocation(source, offset, filePath, config);
	const infile = location.file === null;
	// A date tree files it under the day it was closed (else today).
	const day = getPlanning(source, h.line.from, config).CLOSED?.date ?? ctx.now.date;
	const eol = eolOf(source);
	// The tree as it will be pasted: context added, then levels set by the location.
	const ownText = tree.text.replace(/[ \t\r\n]*$/, '') + eol;
	const text = withContext(
		ownText,
		tree,
		olp.join('/'),
		h.keyword?.value ?? null,
		ctx,
		infile,
		config,
	);

	if (infile) {
		// As org-archive-subtree: make room and paste first, then cut the original
		// (with its trailing blank lines), then recount the old parent's cookie.
		const point = archivePoint(source, location.heading, day);
		// What was put in before the tree has moved it. Its end is known from the
		// original: pasting may close a block left open, and hide the headings after it.
		const shown = tree.text.replace(/[ \t\r\n]*$/, '').length;
		let from = point.moved(tree.from);
		let to = point.moved(tree.from + shown - 1) + 1;
		// The archive's own heading can't be filed under itself.
		if (point.heading !== null && point.heading >= from && point.heading < to) return null;
		const level = point.level || tree.level;
		const pasted = shiftLevels(text, level - tree.level);
		const placed = point.text.slice(0, point.at) + pasted + point.text.slice(point.at);
		const before = from < point.at;
		if (!before) {
			from += pasted.length;
			to += pasted.length;
		}
		while (to < (before ? point.at : placed.length) && /[ \t\r\n]/.test(placed[to]!)) to += 1;
		const parent = parentHeading(placed, from, config);
		let rest = placed.slice(0, from) + placed.slice(to);
		if (parent !== null) rest = applyChanges(rest, updateTodoCookies(rest, parent, config));
		return {
			source: [{ from: 0, to: source.length, insert: rest }],
			archivePath: null,
			archiveText: null,
		};
	}

	const header = archive === null ? `${eol}Archived entries from file ${ctx.file}${eol}${eol}` : '';
	const point = archivePoint((archive ?? '') + header, location.heading, day);
	const level = point.level || tree.level;
	const pasted = shiftLevels(text, level - tree.level);
	const archiveText = point.text.slice(0, point.at) + pasted + point.text.slice(point.at);
	const parent = parentHeading(source, tree.from, config);
	let rest = source.slice(0, tree.from) + source.slice(tree.to);
	if (parent !== null) rest = applyChanges(rest, updateTodoCookies(rest, parent, config));
	return {
		source: [{ from: 0, to: source.length, insert: rest }],
		archivePath: location.file,
		archiveText,
	};
}
