/// A table and its `#+TBLFM:` lines as one thing to edit: read together,
/// changed together, and written back together, so formulas follow their rows
/// and columns. Also the formulas offered for a field.

import { owningHeadline } from './headline';
import { getFileKeyword, scanFileKeywords } from './keywords';
import { getProperties } from './properties';
import { parentHeading } from './statistics';
import type { TableRow } from './table';
import { formatTable, tableAt, type TableBlock } from './table-edit';
import {
	compareFormulas,
	formulaFields,
	formulaLines,
	parseFormulas,
	recalculate,
	shiftFormulas,
	writeFormula,
	type Formula,
	type FormulaContext,
	type Problem,
	type Shift,
} from './table-formula';
import { detectEol, splitLines, type Change } from './text';
import { DEFAULT_KEYWORD_CONFIG, type KeywordConfig } from './types';

export interface TableSource {
	table: TableBlock;
	/** What follows `#+TBLFM:` on each such line. Only the first counts. */
	formulas: string[];
	/** The table and its formulas. */
	from: number;
	to: number;
}

const after = (line: string) => line.slice(line.indexOf(':') + 1).trim();

export function tableSource(source: string, offset: number): TableSource | null {
	const table = tableAt(source, offset);
	if (!table) return null;
	const lines = formulaLines(source, table);
	return {
		table,
		formulas: lines.map((l) => after(l.text)),
		from: table.from,
		to: lines.at(-1)?.to ?? table.to,
	};
}

/** Write rows (aligned as `org-table-align` does) and formulas over the table at `offset`. */
export function tableChanges(
	source: string,
	offset: number,
	rows: readonly TableRow[],
	formulas: readonly string[],
): Change[] {
	const table = tableAt(source, offset);
	if (!table) return [];
	const eol = detectEol(source);
	const out: Change[] = [];
	const text = formatTable(rows, table.indent, eol);
	if (text !== source.slice(table.from, table.to))
		out.push({ from: table.from, to: table.to, insert: text });
	const lines = formulaLines(source, table);
	lines.forEach((line, i) => {
		const now = formulas[i] ?? '';
		if (now === after(line.text)) return;
		// (An empty line stays while others follow: the next would count instead.)
		if (!now && lines.length === 1) out.push({ from: table.to, to: line.to, insert: '' });
		else {
			const start = line.from + line.text.indexOf(':') + 1;
			out.push({ from: start, to: line.to, insert: now ? ` ${now}` : '' });
		}
	});
	if (!lines.length && formulas[0]) {
		const insert = `${eol}${table.indent}#+TBLFM: ${formulas[0]}`;
		out.push({ from: table.to, to: table.to, insert });
	}
	return out;
}

/** Constants, properties and other tables that formulas at `offset` can name. */
export function formulaContext(
	source: string,
	offset: number,
	config: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
): FormulaContext {
	const constants = new Map<string, string>();
	for (const k of scanFileKeywords(source)) {
		if (k.key !== 'CONSTANTS') continue;
		for (const word of k.value.split(/\s+/)) {
			const m = /^([a-zA-Z0-9][_a-zA-Z0-9]*)=(.+)/.exec(word);
			if (m) constants.set(m[1]!, m[2]!);
		}
	}
	/** `org-entry-get` with inheritance. */
	const property = (name: string): string | null => {
		const key = name.toUpperCase();
		let h = owningHeadline(source, offset, config);
		while (h) {
			const found = getProperties(source, h.line.from, config)[key];
			if (found !== undefined) return found;
			const up = parentHeading(source, h.line.from, config);
			h = up === null ? null : owningHeadline(source, up, config);
		}
		const file = getProperties(source, null, config)[key];
		if (file !== undefined) return file;
		// `#+PROPERTY: Name value`; the last counts, and `Name+` adds to it.
		let wide: string | null = null;
		for (const k of scanFileKeywords(source)) {
			const m = k.key === 'PROPERTY' && /^(\S+?)(\+?)(?:\s+(.*))?$/.exec(k.value.trim());
			if (!m || m[1]!.toUpperCase() !== key) continue;
			wide = m[2] && wide !== null ? `${wide} ${m[3] ?? ''}` : (m[3] ?? '');
		}
		return wide ?? (key === 'CATEGORY' ? getFileKeyword(source, 'CATEGORY') : null);
	};
	return {
		constant: (name) =>
			constants.get(name) ?? (name.startsWith('PROP_') ? property(name.slice(5)) : null),
		remote: (name) => {
			const lines = splitLines(source);
			const named = lines.findIndex((l) => {
				const m = /^[ \t]*#\+(?:tbl)?name:[ \t]*(.*?)[ \t]*$/i.exec(l.text);
				return m?.[1]?.toLowerCase() === name.toLowerCase();
			});
			if (named === -1) return null;
			const first = lines.slice(named).find((l) => /^\*+ |^[ \t]*\|/.test(l.text));
			return (first && tableAt(source, first.from)?.rows) ?? null;
		},
	};
}

export interface TableResult {
	changes: Change[];
	problems: Problem[];
}
/** `C-u C-u C-c *`: work out the table at `offset`; null when it has no formulas. */
export function recalculateTable(
	source: string,
	offset: number,
	config?: KeywordConfig,
): TableResult | { error: string } | null {
	const t = tableSource(source, offset);
	if (!t?.formulas[0]) return null;
	const context = formulaContext(source, t.from, config);
	const r = recalculate(t.table.rows, parseFormulas(t.formulas[0]), context);
	if ('error' in r) return r;
	return { changes: tableChanges(source, offset, r.rows, t.formulas), problems: r.problems };
}

// ------------------------------------------------------------------ editing formulas

/** Every formula line, after a row or column was added, removed or moved. */
export const shiftAll = (formulas: readonly string[], change: Shift): string[] =>
	formulas.map((f) => shiftFormulas(f, change));

/**
 * Change one formula in a `#+TBLFM` line: `was` (its left side) goes, `next`
 * comes in its place, or in order as Emacs keeps them. What can't be read is
 * left as it is.
 */
export function setFormula(line: string, was: string | null, next: Formula | null): string {
	const parts = line.trim() ? line.trim().split(/ *:: */) : [];
	const read = (part: string) => parseFormulas(part)[0] ?? null;
	const out: string[] = [];
	let placed = !next;
	for (const part of parts) {
		const f = read(part);
		if (f && (f.lhs === was || f.lhs === next?.lhs)) {
			if (!placed) out.push(writeFormula(next!));
			placed = true;
		} else if (part) out.push(part);
	}
	if (!placed) {
		const at = out.findIndex((part) => {
			const f = read(part);
			return !!f && compareFormulas(next!, f) < 0;
		});
		out.splice(at === -1 ? out.length : at, 0, writeFormula(next!));
	}
	return out.join('::');
}

/** The formula that fills a field, for that field (or a few) alone or for its whole column. */
export function formulaFor(
	rows: readonly TableRow[],
	list: readonly Formula[],
	line: number,
	column: number,
	scope: 'field' | 'column',
	context?: FormulaContext,
): Formula | null {
	const fits = (f: Formula) => {
		if (/^\$[\d<>]/.test(f.lhs) !== (scope === 'column')) return false;
		const fields = [...formulaFields(rows, [f], context).keys()];
		return scope === 'field'
			? fields.includes(`${line},${column}`)
			: fields.some((k) => k.endsWith(`,${column}`));
	};
	return list.find(fits) ?? null;
}

export type Quick = 'vsum' | 'vmean' | 'vmin' | 'vmax' | 'vcount';

const TIME_RE = /^-?\d+:\d\d(?::\d\d)?$/;
const isNumber = (s: string) =>
	/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) || TIME_RE.test(s);
const cellOf = (row: TableRow | undefined, column: number) =>
	row && !row.rule ? (row.cells[column] ?? '').trim() : '';

/** The rule under the header: the first with a row above it. */
const headerRule = (rows: readonly TableRow[]) => {
	const first = rows.findIndex((r) => !r.rule);
	return rows.findIndex((r, i) => r.rule && i > first);
};
/** How formulas name the rule at `line`: `@I`, `@II`… */
const ruleName = (rows: readonly TableRow[], line: number) =>
	`@${'I'.repeat(rows.slice(0, line + 1).filter((r) => r.rule).length)}`;

/**
 * Whether a formula started in a field is for that field alone (a total,
 * under a rule at the end) or for its whole column. Lines count from 0,
 * rules included.
 */
export function formulaScope(rows: readonly TableRow[], line: number): 'field' | 'column' {
	const last = rows.findLastIndex((r) => !r.rule);
	const header = headerRule(rows);
	return line === last && rows[line - 1]?.rule && header !== -1 && header < line - 1
		? 'field'
		: 'column';
}

/** How a field is named on a formula's left side: the last row stays the last (`@>`). */
export function fieldName(rows: readonly TableRow[], line: number, column: number): string {
	const row = rows.slice(0, line + 1).filter((r) => !r.rule).length;
	const all = rows.filter((r) => !r.rule).length;
	return `@${row === all && all > 1 ? '>' : row}$${column + 1}`;
}

/** Sum, average and so on: the fields above, for one field; those to the left, for a column. */
export function quickFormula(
	rows: readonly TableRow[],
	line: number,
	column: number,
	scope: 'field' | 'column',
	fn: Quick,
): string {
	const header = headerRule(rows);
	const used: string[] = [];
	let range: string;
	if (scope === 'field') {
		const headed = header !== -1 && header < line - 1;
		const top = headed ? ruleName(rows, header) : '@<';
		range = `${top}..${headed && rows[line - 1]?.rule ? ruleName(rows, line - 1) : '@-1'}`;
		for (const r of rows.slice(headed ? header + 1 : 0, line)) used.push(cellOf(r, column));
	} else {
		const body = rows.slice(header + 1).filter((r) => !r.rule);
		const numeric = (c: number) => {
			const texts = body.map((r) => cellOf(r, c)).filter(Boolean);
			return texts.length > 0 && texts.filter(isNumber).length * 2 >= texts.length;
		};
		let first = column;
		while (first > 0 && numeric(first - 1)) first -= 1;
		range = first < column ? `$${first + 1}..$${column}` : '$<..$-1';
		for (const r of body) for (let c = first; c < column; c += 1) used.push(cellOf(r, c));
	}
	if (fn === 'vcount') return `${fn}(${range})`;
	if (used.some((s) => TIME_RE.test(s))) return `${fn}(${range});T`;
	// As many decimals as the numbers have, so money stays 13.50, not 13.5.
	const places = Math.max(
		0,
		...used.map((s) => (isNumber(s) ? (s.split('.')[1]?.length ?? 0) : 0)),
	);
	const digits = Math.min(6, fn === 'vmean' ? Math.max(1, places) : places);
	return `${fn}(${range})${digits ? `;%.${digits}f` : ''}`;
}
