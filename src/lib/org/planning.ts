/// Planning lines: `SCHEDULED: <…>`, `DEADLINE: <…>`, `CLOSED: […]`.
///
/// Org recognises exactly one planning line, directly after the headline and
/// before any property drawer. Everything here is bounded to that line, so
/// body text that merely mentions "DEADLINE:" is never rewritten.
///
/// As in org, a line right after the headline that starts with one of the
/// three words is the planning line whatever else is on it: a date range, a
/// diary sexp (`<%%(…)>`) or a note after the date. What isn't a plain date is
/// kept as written, and nothing may be put between it and the headline.

import { addDays, toDayNumber } from './date';
import { headlineAt, lineLevel, type HeadlineScan } from './headline';
import { readTimestamp, withTimestamp } from './timestamp';
import { detectEol, splitLines, type Change, type Line } from './text';
import {
	DEFAULT_KEYWORD_CONFIG,
	PLANNING_ORDER,
	type KeywordConfig,
	type OrgTimestamp,
	type PlanningKind,
	type Span,
} from './types';

const PLANNING_LINE_RE = /^[ \t]*(?:SCHEDULED|DEADLINE|CLOSED):/;
const KEYWORD = /(?<![\p{L}\p{N}_-])(SCHEDULED|DEADLINE|CLOSED):[ \t]*/gu;
/** A value that isn't a date: a diary sexp, or anything else in brackets. */
const OTHER_VALUE_RE = /^(?:<%%\(.*?\)[^>\n]*>|<[^>\n]*>|\[[^\]\n]*\])/;

export interface PlanningEntry {
	kind: PlanningKind;
	timestamp: OrgTimestamp;
	/** Span of `KIND: <timestamp>`. */
	from: number;
	to: number;
	/** Span of the timestamp alone (both dates of a range). */
	tsFrom: number;
	tsTo: number;
	/** The last date of a `<a>--<b>` range, and the dashes before it. */
	until?: { timestamp: OrgTimestamp; dashes: string };
}

export interface PlanningLine {
	line: Line;
	/** The dates on the line, in order. Of a range, the first. */
	entries: PlanningEntry[];
	/** Entries without a date we read (a diary sexp, say), as spans of `KIND: value`. */
	others: (Span & { kind: PlanningKind })[];
}

/** Parse a planning line: `null` unless the line starts with a planning word. */
export function parsePlanningLine(line: Line): PlanningLine | null {
	const text = line.text;
	if (!PLANNING_LINE_RE.test(text)) return null;
	const entries: PlanningEntry[] = [];
	const others: PlanningLine['others'] = [];
	KEYWORD.lastIndex = 0;
	for (let m = KEYWORD.exec(text); m; m = KEYWORD.exec(text)) {
		const kind = m[1] as PlanningKind;
		const at = m.index + m[0].length;
		const read = readTimestamp(text, at);
		if (!read) {
			const value = OTHER_VALUE_RE.exec(text.slice(at))?.[0].length ?? 0;
			const to = value ? at + value : m.index + kind.length + 1;
			others.push({ kind, from: line.from + m.index, to: line.from + to });
			KEYWORD.lastIndex = to;
			continue;
		}
		const until = /^--?/.exec(text.slice(read.to));
		const end = until ? readTimestamp(text, read.to + until[0].length) : null;
		const to = end?.to ?? read.to;
		entries.push({
			kind,
			timestamp: read.timestamp,
			from: line.from + m.index,
			to: line.from + to,
			tsFrom: line.from + read.from,
			tsTo: line.from + to,
			...(end ? { until: { timestamp: end.timestamp, dashes: until![0] } } : {}),
		});
		KEYWORD.lastIndex = to;
	}
	return { line, entries, others };
}

/** The planning line belonging to a headline, if it has one. */
export function findPlanning(lines: readonly Line[], headline: HeadlineScan): PlanningLine | null {
	const next = lines[headline.line.index + 1];
	return next ? parsePlanningLine(next) : null;
}

export type Planning = Record<PlanningKind, OrgTimestamp | null>;

export function getPlanning(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Planning {
	const result: Planning = { SCHEDULED: null, DEADLINE: null, CLOSED: null };
	const lines = splitLines(source);
	const h = headlineAt(source, offset, config, lines);
	if (!h) return result;
	for (const entry of findPlanning(lines, h)?.entries ?? []) result[entry.kind] = entry.timestamp;
	return result;
}

/**
 * Indentation for a new planning line: the file's existing convention if any
 * planning line is indented (`org-adapt-indentation`), otherwise none, which
 * is org's default since 9.5.
 */
function planningIndent(lines: readonly Line[], level: number): string {
	for (let i = 1; i < lines.length; i += 1) {
		if (!lineLevel(lines[i - 1]!)) continue;
		const planning = parsePlanningLine(lines[i]!);
		if (planning) {
			const indent = /^[ \t]*/.exec(lines[i]!.text)![0];
			return indent.length > 0 ? ' '.repeat(level + 1) : '';
		}
	}
	return '';
}

/**
 * Set or (with `null`) remove one planning entry, leaving others untouched.
 * A missing planning line is created directly after the headline.
 */
export function setPlanning(
	source: string,
	offset: number,
	kind: PlanningKind,
	timestamp: OrgTimestamp | null,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): Change[] {
	const lines = splitLines(source);
	const h = headlineAt(source, offset, config, lines);
	if (!h) return [];
	const planning = findPlanning(lines, h);

	if (!planning) {
		if (!timestamp) return [];
		const indent = planningIndent(lines, h.level);
		const eol = h.line.eol || (source.includes('\r\n') ? '\r\n' : '\n');
		const text = `${indent}${kind}: ${timestamp.raw}`;
		// A headline on the last line without a terminator gets one first.
		return h.line.eol
			? [{ from: h.line.end, to: h.line.end, insert: `${text}${eol}` }]
			: [{ from: h.line.end, to: h.line.end, insert: `${eol}${text}` }];
	}

	const { line, entries, others } = planning;
	const text = line.text;
	// Of a word written twice, org reads the last.
	const existing = entries.findLast((e) => e.kind === kind);
	const other = others.findLast((o) => o.kind === kind);
	if (timestamp) {
		if (existing) {
			if (timestamp.raw === existing.timestamp.raw) return [];
			return [{ from: existing.tsFrom, to: existing.tsTo, insert: moved(existing, timestamp) }];
		}
		if (other) return [{ from: other.from, to: other.to, insert: `${kind}: ${timestamp.raw}` }];
		// Insert in org's canonical order relative to the entries already present.
		const rank = PLANNING_ORDER.indexOf(kind);
		const all = [...entries, ...others].sort((a, b) => a.from - b.from);
		const after = all.find((e) => PLANNING_ORDER.indexOf(e.kind) > rank);
		if (after) return [{ from: after.from, to: after.from, insert: `${kind}: ${timestamp.raw} ` }];
		// After the last entry, and after any note that goes with it.
		const last = all[all.length - 1]!.to;
		const at = Math.max(last, line.from + text.trimEnd().length);
		return [{ from: at, to: at, insert: ` ${kind}: ${timestamp.raw}` }];
	}

	const gone: Span[] = [...entries, ...others].filter((e) => e.kind === kind);
	if (!gone.length) return [];
	if (gone.length === entries.length + others.length) {
		// Removing the only entry removes the whole line; a note on it stays, after the drawer.
		const note = gone
			.reduceRight((t, g) => t.slice(0, g.from - line.from) + t.slice(g.to - line.from), text)
			.trim();
		const cut = { from: line.from, to: line.end, insert: '' };
		if (!note) return [cut];
		const at = drawerEnd(lines, line.index + 1);
		const eol = line.eol || detectEol(source);
		return at === null
			? [{ from: line.from, to: line.to, insert: note }]
			: [cut, { from: at.end, to: at.end, insert: at.eol ? `${note}${eol}` : `${eol}${note}` }];
	}
	return gone.map(({ from, to }) => {
		let start = from - line.from;
		let end = to - line.from;
		while (/[ \t]/.test(text[end] ?? '')) end += 1;
		if (end === text.length) {
			end = to - line.from;
			while (/[ \t]/.test(text[start - 1] ?? '')) start -= 1;
		}
		return { from: line.from + start, to: line.from + end, insert: '' };
	});
}

/** The text of an entry's date set to `next`: a range keeps its length, its end moving along. */
function moved(entry: PlanningEntry, next: OrgTimestamp): string {
	if (!entry.until) return next.raw;
	const { timestamp: end, dashes } = entry.until;
	const days = toDayNumber(next.date) - toDayNumber(entry.timestamp.date);
	return next.raw + dashes + withTimestamp(end, { date: addDays(end.date, days) }).raw;
}

/** The last line of the property drawer starting at `index`, if there is one. */
function drawerEnd(lines: readonly Line[], index: number): Line | null {
	if (!/^[ \t]*:PROPERTIES:[ \t]*$/i.test(lines[index]?.text ?? '')) return null;
	for (let i = index + 1; i < lines.length && !lineLevel(lines[i]!); i += 1)
		if (/^[ \t]*:END:[ \t]*$/i.test(lines[i]!.text)) return lines[i]!;
	return null;
}
