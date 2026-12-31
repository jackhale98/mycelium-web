/// Table formulas: the `#+TBLFM:` line under a table, recalculated as Emacs
/// does (`org-table-recalculate`): column formulas row by row, then field
/// formulas, with references, ranges, names, constants, formats and
/// durations. The arithmetic is Calc's (`calc.ts`). Emacs Lisp formulas are
/// left for Emacs: their fields keep the values they have.

import { calc, type CalcModes } from './calc';
import { fixed, formatNumber, numberToString, toNumber } from './number-format';
import type { TableRow } from './table';
import type { TableBlock } from './table-edit';
import { splitLines, type Line } from './text';

export interface Formula {
	/** What it fills, as written: `$3`, `@2$3`, `@>$2`, `@2$1..@4$2`; a named field without its `$`. */
	lhs: string;
	rhs: string;
}

export interface FormulaContext {
	/** `#+CONSTANTS`, and `$PROP_…` from the heading's properties. */
	constant?: (name: string) => string | null;
	/** The table named `name` in this file. */
	remote?: (name: string) => TableRow[] | null;
	now?: () => Date;
}

export interface Problem {
	formula: Formula;
	why: string;
}

export type Recalculated =
	/** Nothing was changed: what Emacs would stop at. */
	| { error: string }
	| {
			rows: TableRow[];
			/** Formulas not worked out here; their fields are as they were. */
			problems: Problem[];
	  };

class FormulaError extends Error {}
const stop = (why: string): never => {
	throw new FormulaError(why);
};

// ---------------------------------------------------------------------------
// The #+TBLFM lines

const TBLFM_RE = /^([ \t]*#\+tblfm:)(.*)$/i;

/** The `#+TBLFM:` lines right under a table (blank lines may come first). Only the first is used. */
export function formulaLines(source: string, table: Pick<TableBlock, 'to'>): Line[] {
	const lines = splitLines(source);
	let i = lines.findIndex((l) => l.from > table.to);
	if (i === -1) return [];
	const start = i;
	while (i < lines.length && !lines[i]!.text.trim()) i += 1;
	const out: Line[] = [];
	while (i < lines.length && TBLFM_RE.test(lines[i]!.text)) out.push(lines[i++]!);
	return out.length || start === i ? out : [];
}

/** `org-table-get-stored-formulas` */
export function parseFormulas(line: string): Formula[] {
	const text = (TBLFM_RE.exec(line)?.[2] ?? line).trim();
	const out: Formula[] = [];
	for (const s of text.split(/ *:: */)) {
		const m = /^(@[-+I<>0-9.$@]+|\$(?:[_a-zA-Z0-9]+|[<>]+)) *= *(.*[^ \t])/.exec(s);
		if (!m) continue;
		const lhs = m[1]!;
		out.push({ lhs: /^(?:@|\$(?:\d+|[<>]+)$)/.test(lhs) ? lhs : lhs.slice(1), rhs: m[2]! });
	}
	return out;
}

/** `org-table-formula-make-cmp-string`: columns, then fields by row and column, then named fields. */
function sortKey(lhs: string): string {
	const pad = (n: string) => n.padStart(5, '0');
	const end = /^\$(<+|>+)$/.exec(lhs)?.[1];
	if (end) return `$${end.startsWith('<') ? `0${9000 + end.length}` : `1${9000 - end.length}`}`;
	const m = /^(?:@(\d+))?(?:\$?(\d+))?(\$?[a-zA-Z0-9]+)?/.exec(lhs)!;
	return `${m[1] ? `@${pad(m[1])}` : ''}${m[2] ? `$${pad(m[2])}` : ''}${m[3] ? `@@${m[3]}` : ''}`;
}
/** The order Emacs keeps formulas in. */
export const compareFormulas = (a: Formula, b: Formula): number => {
	const [x, y] = [sortKey(a.lhs), sortKey(b.lhs)];
	return x < y ? -1 : x > y ? 1 : 0;
};

export const writeFormula = (f: Formula) => `${/^[@$]/.test(f.lhs) ? '' : '$'}${f.lhs}=${f.rhs}`;

// ---------------------------------------------------------------------------
// The table, as formulas see it

interface Named {
	name: string;
	line: number;
	column: number;
}

/** `org-table-analyze`: counted from 1, as formulas count. */
class Sheet {
	readonly cells: (string[] | null)[];
	/** Rules, with one more after the last line. */
	private readonly rules: boolean[];
	/** Where each data row is, from 1. */
	readonly rows: number[];
	readonly columnNames = new Map<string, number>();
	readonly parameters = new Map<string, string>();
	readonly named: Named[] = [];
	columns: number;

	constructor(rows: readonly TableRow[]) {
		this.columns = Math.max(1, ...rows.map((r) => (r.rule ? 0 : r.cells.length)));
		this.cells = rows.map((r) =>
			r.rule ? null : Array.from({ length: this.columns }, (_, i) => (r.cells[i] ?? '').trim()),
		);
		this.rules = [...this.cells.map((c) => c === null), true];
		this.rows = [-1, ...this.cells.flatMap((c, i) => (c ? [i] : []))];
		const isName = (s: string) => /^[a-zA-Z][_a-zA-Z0-9]*$/.test(s);
		const names = this.cells.find((c) => c?.[0] === '!');
		names?.slice(1).forEach((s, i) => {
			if (isName(s) && !this.columnNames.has(s)) this.columnNames.set(s, i + 2);
		});
		for (const c of this.cells) {
			if (c?.[0] !== '$') continue;
			for (const field of c.slice(1)) {
				const m = /^([a-zA-Z][_a-zA-Z0-9]*|%) *= *(.*)/.exec(field);
				if (m) this.parameters.set(m[1]!, m[2]!);
			}
		}
		this.cells.forEach((c, i) => {
			if (c?.[0] !== '_' && c?.[0] !== '^') return;
			const line = i + (c[0] === '_' ? 1 : -1);
			const beside = this.cells[line];
			c.slice(1).forEach((name, k) => {
				if (!beside || !isName(name)) return;
				this.parameters.set(name, beside[k + 1]!);
				this.named.unshift({ name, line, column: k + 2 });
			});
		});
	}

	/** Lines back to rows, fields as wide as they've become. */
	result(): TableRow[] {
		return this.cells.map((c) => (c ? { cells: [...c] } : { rule: true }));
	}

	get(line: number, column: number): string {
		return this.cells[line]?.[column - 1] ?? stop('It refers to a column that isn’t there');
	}
	set(line: number, column: number, value: string) {
		if (column > this.columns) {
			for (const c of this.cells) if (c) while (c.length < column) c.push('');
			this.columns = column;
		}
		this.cells[line]![column - 1] = value;
	}

	/** `org-table-line-to-dline` */
	dataRow(line: number, above = false): number {
		const last = this.rows.length - 1;
		if (last < 1 || this.rows[1]! > line || this.rows[last]! < line)
			return stop('It fills rows that aren’t there');
		for (let i = 1; i <= last; i += 1) {
			if (this.rows[i] === line) return i;
			if (this.rows[i]! > line) return above ? i - 1 : i;
		}
		return last;
	}

	/** `org-table--descriptor-line`: the line `3`, `-1`, `II` or `I+2` is. */
	line(text: string, from: number): number {
		if (/^\d+$/.test(text)) {
			const line = Number(text) > 0 ? this.rows[Number(text)] : -1;
			if (line === undefined) return stop(`There’s no row @${text}`);
			return line < 0 ? from : line;
		}
		const m = /^(([-+])?(I+))?(([-+])?(\d+))?/.exec(text)!;
		const [, , ruleWay, rule, , rowWay, row] = m;
		if ((!rule && !row) || (rule && row && !rowWay)) return stop(`“@${text}” isn’t a row`);
		let at = from;
		if (rule) {
			let n = rule.length;
			if (!ruleWay) {
				at = 0;
				if (this.rules[0]) n -= 1;
			}
			at = this.step(true, n, at, ruleWay === '-', text);
		}
		if (row) at = this.step(false, Number(row), at, rowWay === '-', text);
		return at;
	}
	/** `org-table--row-type`: the `n`th rule, or data row, from `at`. */
	private step(rule: boolean, n: number, at: number, back: boolean, text: string): number {
		const size = this.rules.length;
		let i = at;
		for (let k = 0; k < n; k += 1)
			do i += back ? -1 : 1;
			while (i >= 0 && i < size && this.rules[i] !== rule);
		if (i < 0 || i >= size) return stop(`“@${text}” is outside the table`);
		return i === size - 1 ? i - 1 : i;
	}

	/** `org-table-get-range`: a field, or the fields that aren't rules in a rectangle. */
	range(text: string, line: number, column: number): string | string[] {
		const c = this.corners(text, line, column);
		if (!c.range || (c.top === c.bottom && c.left === c.right)) {
			let at = c.top;
			while (at < this.cells.length && !this.cells[at]) at += 1;
			return this.get(at, c.left);
		}
		const out: string[] = [];
		for (let r = c.top; r <= c.bottom; r += 1) {
			if (!this.cells[r]) continue;
			for (let k = c.left; k <= c.right; k += 1) out.push(this.get(r, k));
		}
		return out;
	}
	corners(text: string, line: number, column: number) {
		const m = RANGE_RE.exec(text.replace(/^(\$\d+\.\.)(\$\d+)$/, '@0$1@0$2'));
		if (!m) return stop(`“${text}” isn’t a range`);
		const col = (s: string | undefined) => {
			const n = Number(s?.slice(1) ?? 0);
			return n === 0 ? column : /^\$[-+]/.test(s!) ? column + n : n;
		};
		const row = (s: string | undefined) => (s ? this.line(s, line) : line);
		const range = m[3] !== undefined;
		const [r1, c1] = [row(m[1]), col(m[2])];
		const [r2, c2] = range ? [row(m[4]), col(m[5])] : [r1, c1];
		return {
			range,
			top: Math.min(r1, r2),
			bottom: Math.max(r1, r2),
			left: Math.min(c1, c2),
			right: Math.max(c1, c2),
		};
	}

	/** `org-table-formula-handle-first/last-rc`: `@<`, `$>>` and so on as numbers. */
	ends(text: string): string {
		return text.replace(/([@$])(<+|>+)|remote\([^)]+\)/g, (all, kind?: string, ends?: string) => {
			if (!kind || !ends) return all;
			const size = kind === '@' ? this.rows.length - 1 : this.columns;
			const n = ends[0] === '<' ? ends.length : size - ends.length + 1;
			if (n < 1 || n > size) stop(`“${all}” is outside the table`);
			return `${kind}${n}`;
		});
	}

	/** `org-table-formula-substitute-names` */
	names(text: string, constant: FormulaContext['constant']): string {
		const lisp = text.startsWith("'");
		const duration = /;.*[Tt]/.test(text);
		let out = text.replace(/\$([a-zA-Z][_a-zA-Z0-9]*)\b/g, (all, name: string) => {
			const column = this.columnNames.get(name);
			return column === undefined ? all : `$${column}`;
		});
		out = out.replace(/\$([a-zA-Z][_a-zA-Z0-9]*)|\bremote\([^)]*\)/g, (all, name?: string) => {
			if (!name) return all;
			const found = this.parameters.get(name) ?? constant?.(name) ?? null;
			if (found === null) return stop(`Nothing here is called “$${name}”`);
			const value = duration && found.trim() ? toSeconds(found) : found;
			return lisp ? value : `(${value})`;
		});
		return out;
	}
}

const RANGE_RE =
	/@([-+]?I*[-+]?[0-9]*)(\$[-+]?[0-9]+)?(\.\.@?([-+]?I*[-+]?[0-9]*)(\$[-+]?[0-9]+)?)?/;

// ---------------------------------------------------------------------------
// Durations and dates

const normalNumber = (text: string) => numberToString(toNumber(text));

/** `org-table-time-string-to-seconds` */
function toSeconds(text: string): string {
	if (text === '') return text;
	const hms = /(-?)(\d+):(\d+):(\d+)/.exec(text);
	const hm = hms || ANY_DATE_RE.test(text) ? null : /(-?)(\d+):(\d+)/.exec(text);
	const m = hms ?? hm;
	if (!m) return normalNumber(text);
	const s = Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0);
	return String(m[1] && s ? -s : s);
}
/** `org-table-time-seconds-to-string`: `H:MM:SS` (`T`), `HH:MM` (`U`) or hours (`t`). */
function fromSeconds(value: string, as: 'T' | 'U' | 't'): string {
	const { n } = toNumber(value);
	if (Math.abs(n) > Number.MAX_SAFE_INTEGER) return stop('It gives a time that’s too long');
	const s = as === 't' ? Math.abs(n) : Number(fixed(Math.abs(n), 0));
	const two = (x: number) => String(Math.floor(x)).padStart(2, '0');
	const text =
		as === 't'
			? fixed(s / 3600, 2)
			: `${two(s / 3600)}:${two((s % 3600) / 60)}${as === 'T' ? `:${two(s % 60)}` : ''}`;
	return n < 0 ? `-${text}` : text;
}

const ANY_DATE_RE = /[[<]\d{4}-\d\d-\d\d(?: [^\n]*?)?[\]>]/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Dates as Calc reads them: `[2026-01-05 lun. 9:30 +1w]` is `<2026-01-05 Mon 09:30>`. */
const plainDates = (text: string) =>
	text.replace(
		/\[(\d{4})-(\d\d)-(\d\d)((?: [^\n]*?)?)\]|<(\d{4})-(\d\d)-(\d\d)((?: [^\n]*?)?)>/g,
		(_, ...m: (string | undefined)[]) => {
			const [y, mo, d, rest] = m[0] !== undefined ? m : m.slice(4);
			const time = /(\d{1,2}):(\d\d)/.exec(rest ?? '');
			const at = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
			const two = (n: number) => String(n).padStart(2, '0');
			const date = `${at.getUTCFullYear()}-${two(at.getUTCMonth() + 1)}-${two(at.getUTCDate())}`;
			return `<${date} ${DAYS[at.getUTCDay()]}${time ? ` ${two(Number(time[1]))}:${time[2]}` : ''}>`;
		},
	);

// ---------------------------------------------------------------------------
// Working formulas out

const LISP = 'It’s an Emacs Lisp formula, which only Emacs can work out';

/** One field's new text; or why it can't be worked out here. (`org-table-eval-formula`) */
function evaluate(
	sheet: Sheet,
	formula: string,
	line: number,
	column: number,
	ctx: FormulaContext,
): { text: string } | { why: string } {
	const modes: Partial<CalcModes> = ctx.now ? { now: ctx.now } : {};
	let fmt: string | null = null;
	let duration: 'T' | 'U' | 't' | null = null;
	let numbers = false;
	let keepEmpty = false;
	let form = formula;
	const cut = formula.lastIndexOf(';');
	if (cut !== -1) {
		fmt = (sheet.parameters.get('%') ?? '') + formula.slice(cut + 1);
		form = formula.slice(0, cut);
		const styles = { n: 'float', f: 'fix', s: 'sci', e: 'eng' } as const;
		for (let m; (m = /([pnfse])(-?\d+)/.exec(fmt)); fmt = fmt.replace(m[0], '')) {
			const n = Number(m[2]);
			if (m[1] === 'p') {
				if (n < 3 || n > 100) return { why: 'It asks for a precision that isn’t supported' };
				modes.prec = n;
			} else modes.format = [styles[m[1] as keyof typeof styles], n];
		}
		for (let m; (m = /[tTUNLEDRFSu]/.exec(fmt)); fmt = fmt.replace(m[0], '')) {
			const flag = m[0];
			if (flag === 't' || flag === 'T' || flag === 'U') {
				duration = flag;
				numbers = true;
			} else if (flag === 'N') numbers = true;
			else if (flag === 'E') keepEmpty = true;
			else if (flag === 'D') modes.angle = 'deg';
			else if (flag === 'R') modes.angle = 'rad';
			else if (flag !== 'L') return { why: `Its “${flag}” mode isn’t supported` };
		}
		if (!fmt.trim()) fmt = null;
	}
	if (form.startsWith("'(")) return { why: LISP };

	const seconds = (v: string) => (duration ? toSeconds(v) : v);
	/** `org-table-make-reference` */
	const reference = (v: string | string[]): string => {
		if (typeof v === 'string') {
			const field = seconds(v);
			if (field.trim()) return `(${numbers ? normalNumber(field) : field})`;
			return !keepEmpty || numbers ? '(0)' : 'nan';
		}
		const items = v.map(seconds).filter((x) => keepEmpty || x.trim());
		return `[${items
			.map((x) => (x.trim() ? (numbers ? normalNumber(x) : x) : numbers ? '0' : 'nan'))
			.join(',')}]`;
	};
	const cells = sheet.cells[line]!;
	const field = (text: string, n: number) => {
		const v = cells[(n === 0 ? column : Math.max(n, 1)) - 1];
		return v ?? stop(`There’s no column “${text}”`);
	};
	/** Replace the first match again and again, as Emacs does. */
	const each = (re: RegExp, value: (m: RegExpExecArray) => string | null) => {
		for (let i = 0; ; i += 1) {
			const m = re.exec(form);
			const v = m && value(m);
			if (!m || v === null) return;
			if (i > 500) stop('A field’s text looks like a reference, and goes round in circles');
			form = form.slice(0, m.index) + v + form.slice(m.index + m[0].length);
		}
	};

	form = form.replace(/@#/g, () => String(sheet.dataRow(line))).replace(/\$#/g, String(column));
	if (/&[-+0-9I]/.test(form)) stop('It has a reference written the old way, with &');
	form = form.replace(
		/(\bremote\([ \t]*)([@$][^ \t,]+)(?=[ \t]*,[ \t]*[^\n)]+\))/g,
		(_, open: string, at: string) => {
			const ref = sheet.ends(at);
			const v = sheet.range(/^\$\d+$/.test(ref) ? `@0${ref}` : ref, line, column);
			return open + (typeof v === 'string' ? v : stop(`“${at}” isn’t one field`));
		},
	);
	each(/\bremote\([ \t]*([^,)]+)[ \t]*,[ \t]*([^\n)]+)\)/, (m) => {
		const name = m[1]!.trim();
		const rows = ctx.remote?.(name);
		if (!rows) return stop(`There’s no table named “${name}” in this note`);
		const other = new Sheet(rows);
		const ref = other.names(other.ends(refsToRc(m[2]!)), ctx.constant);
		const r = RANGE_RE.exec(ref);
		return reference(r && r[0].length > 1 ? other.range(r[0], 0, 1) : ref);
	});
	each(RANGE_RE, (m) => {
		if (m[0].length <= 1) return null;
		const v = reference(sheet.range(m[0], line, column));
		return v.includes(form) ? stop(`“${m[0]}” isn’t a reference`) : v;
	});
	each(/\$([-+]?\d+)\.\.\$([-+]?\d+)/, (m) => {
		const at = (s: string) => Number(s) + (/^[-+]/.test(s) ? column : 0);
		const [a, b] = [at(m[1]!), at(m[2]!)];
		if (a < 1 || b > cells.length || a > b + 1) return stop(`“${m[0]}” is outside the table`);
		return reference(cells.slice(a - 1, b));
	});
	each(/\$([-+]?\d+)/, (m) => {
		const n = Number(m[1]) + (/^[-+]/.test(m[1]!) ? column : 0);
		const v = reference(field(m[0], n));
		return v.includes(form) ? stop(`“${m[0]}” isn’t a reference`) : v;
	});

	form = plainDates(form);
	let value: string;
	if (duration && /^\d+:\d+(?::\d+)?$/.test(form)) value = form;
	else {
		const r = calc(form, { ...modes, number: numbers && !keepEmpty });
		if ('unsupported' in r) return { why: r.unsupported };
		// (Emacs stops at a duration that can’t be worked out.)
		if ('error' in r) return duration ? { why: 'It doesn’t give a time' } : { text: '#ERROR' };
		value = r.text;
	}
	if (duration)
		value = fromSeconds(/^\d+:\d+(?::\d+)?$/.test(value) ? toSeconds(value) : value, duration);
	if (fmt !== null) {
		const text = formatNumber(fmt, toNumber(value));
		return text === null ? { why: `“${fmt}” isn’t a number format` } : { text: text.trim() };
	}
	return { text: value.replace(/<(\d{4}-\d\d-\d\d(?: [^\n]*?)?)>/g, '[$1]').trim() };
}

/** `B3` as `@3$2`, `B&` as `$2`, for whole formulas (`org-table-convert-refs-to-rc`). */
export function refsToRc(text: string): string {
	return text.replace(
		/;[^\r\n:]+|\bremote\([^,)]*\)|(?<![\w$])([a-zA-Z]+)(?:(\d+)\b|&)/g,
		(all, letters: string | undefined, row: string | undefined, at: number) => {
			if (!letters || letters.length > 2) return all;
			if (text[at - 1] === '.' && text[at - 2] !== '.') return all;
			const column = [...letters.toUpperCase()].reduce(
				(n, ch) => n * 26 + ch.charCodeAt(0) - 64,
				0,
			);
			return row === undefined ? `$${column}` : `@${Number(row)}$${column}`;
		},
	);
}

/** `B` for 2, `AA` for 27. */
export function columnLetters(n: number): string {
	let s = '';
	for (let k = n; k > 0; k = Math.floor((k - 1) / 26))
		s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
	return s;
}

/** Fields a formula fills: `[line, column]` pairs, counted from 0 (its line may be any row, for a column). */
interface Plan {
	columns: { formula: Formula; rhs: string; column: number }[];
	fields: { formula: Formula; rhs: string; line: number; column: number }[];
	/** The lines column formulas fill. */
	lines: number[];
	problems: Map<Formula, string>;
}

/** Which formula fills which field, as `org-table-recalculate` sorts them out. */
function plan(sheet: Sheet, formulas: readonly Formula[], ctx: FormulaContext): Plan {
	const seen = new Set<string>();
	for (const { lhs } of formulas) {
		if (seen.has(lhs)) stop(`There are two formulas for ${lhs}`);
		seen.add(lhs);
	}
	const sorted = [...formulas].sort((a, b) => (a.lhs < b.lhs ? -1 : a.lhs > b.lhs ? 1 : 0));
	const out: Plan = { columns: [], fields: [], lines: [], problems: new Map() };
	for (const formula of sorted) {
		const { lhs } = formula;
		const before = out.fields.length;
		try {
			const rhs = formula.rhs.startsWith("'(")
				? formula.rhs
				: sheet.names(sheet.ends(formula.rhs), ctx.constant);
			const add = (line: number, column: number) => {
				if (column < 1 || column > 1000) stop('It fills a column that isn’t there');
				out.fields.push({ formula, rhs, line, column });
			};
			if (/^@-?I/.test(lhs)) stop('It can’t fill fields counted from a rule (@I)');
			if (/^@[-+]|\.\.@?[-+]|\$[-+]/.test(lhs)) stop(`“${lhs}” isn’t a field`);
			const to = sheet.ends(lhs);
			if (to !== lhs && seen.has(to)) stop(`There’s another formula for ${to}`);
			const row = (n: number) =>
				(n > 0 ? sheet.rows[n] : undefined) ?? stop(`There’s no row @${n}`);
			const one = /^@(\d+)\$(\d+)$/.exec(to);
			const whole = /^@(\d+)$/.exec(to);
			if (/^\$\d+$/.test(to)) {
				const column = Number(to.slice(1));
				if (column < 1 || column > 1000) stop('It fills a column that isn’t there');
				out.columns.push({ formula, rhs, column });
			} else if (one) add(row(Number(one[1])), Number(one[2]));
			else if (whole) for (let c = 1; c <= sheet.columns; c += 1) add(row(Number(whole[1])), c);
			else if (/^[a-zA-Z]/.test(to)) {
				const at = sheet.named.find((n) => n.name === to);
				if (!at) stop(`No field here is called “${to}”`);
				else add(at.line, at.column);
			} else {
				const c = sheet.corners(to, 0, 1);
				const last = sheet.dataRow(c.bottom, true);
				for (let r = sheet.dataRow(c.top); r <= last; r += 1)
					for (let k = c.left; k <= c.right; k += 1) add(sheet.rows[r]!, k);
			}
		} catch (e) {
			if (!(e instanceof FormulaError)) throw e;
			out.fields.length = before;
			out.problems.set(formula, e.message);
		}
	}
	const filled = new Set<string>();
	for (const { line, column } of out.fields) {
		const key = `${line},${column}`;
		if (filled.has(key)) stop('Two formulas fill the same field');
		filled.add(key);
	}

	// Which rows: marked ones if any are marked, else those after the first rule.
	const mark = (line: number) => sheet.cells[line]?.[0] ?? '';
	const lines = sheet.rows.slice(1);
	if (lines.some((l) => /^[!$^_#*]$/.test(mark(l))))
		out.lines = lines.filter((l) => mark(l) === '#' || mark(l) === '*');
	else {
		const rule = sheet.cells.findIndex((c, i) => !c && i > (lines[0] ?? 0));
		const body = rule === -1 ? [] : lines.filter((l) => l > rule);
		out.lines = (body.length ? body : lines).filter((l) => mark(l) !== '/');
	}
	return out;
}

/** Once through every formula (`C-c C-c` on the `#+TBLFM` line). */
function once(rows: readonly TableRow[], formulas: readonly Formula[], ctx: FormulaContext) {
	const sheet = new Sheet(rows);
	const todo = plan(sheet, formulas, ctx);
	const { problems } = todo;
	const problem = (formula: Formula, why: string) => {
		if (!problems.has(formula)) problems.set(formula, why);
	};
	const fill = (formula: Formula, rhs: string, line: number, column: number) => {
		try {
			const r = evaluate(sheet, rhs, line, column, ctx);
			if ('text' in r) sheet.set(line, column, r.text.replace(/\|/g, '\\vert{}'));
			else problem(formula, r.why);
		} catch (e) {
			if (!(e instanceof FormulaError)) throw e;
			problem(formula, e.message);
		}
	};
	const taken = new Set(todo.fields.map((f) => `${f.line},${f.column}`));
	// A formula for a column past the last makes it.
	for (const line of todo.lines)
		for (const { formula, rhs, column } of todo.columns) {
			if (column > sheet.columns) sheet.set(line, column, '');
			if (!taken.has(`${line},${column}`)) fill(formula, rhs, line, column);
		}
	for (const { formula, rhs, line, column } of todo.fields) {
		if (column > sheet.columns) problem(formula, 'It fills a column that isn’t there');
		else fill(formula, rhs, line, column);
	}
	return {
		rows: sheet.result(),
		problems: [...problems].map(([formula, why]) => ({ formula, why })),
	};
}

const same = (a: readonly TableRow[], b: readonly TableRow[]) =>
	a.every((r, i) => {
		const o = b[i]!;
		if (r.rule || o.rule) return !!r.rule === !!o.rule;
		return r.cells.length === o.cells.length && r.cells.every((c, k) => c === o.cells[k]);
	});

/**
 * Work every formula out. A field may depend on one that's worked out after
 * it, so this goes on until nothing changes (`org-table-iterate`); a formula
 * that never settles (`$2=$2+1`) is worked out `once`, or with `settled`,
 * not at all.
 */
export function recalculate(
	rows: readonly TableRow[],
	formulas: readonly Formula[],
	ctx: FormulaContext = {},
	{ settled = false } = {},
): Recalculated {
	try {
		const first = once(rows, formulas, ctx);
		let last = first;
		for (let i = 1; i < 10; i += 1) {
			const next = once(last.rows, formulas, ctx);
			if (same(last.rows, next.rows)) return next;
			last = next;
		}
		return settled ? { rows: [...rows], problems: first.problems } : first;
	} catch (e) {
		if (e instanceof FormulaError) return { error: e.message };
		throw e;
	}
}

/** The formula that fills each field: `line,column`, both counted from 0. */
export function formulaFields(
	rows: readonly TableRow[],
	formulas: readonly Formula[],
	ctx: FormulaContext = {},
): Map<string, Formula> {
	const out = new Map<string, Formula>();
	try {
		const todo = plan(new Sheet(rows), formulas, ctx);
		for (const line of todo.lines)
			for (const { formula, column } of todo.columns) out.set(`${line},${column - 1}`, formula);
		for (const { formula, line, column } of todo.fields) out.set(`${line},${column - 1}`, formula);
	} catch (e) {
		if (!(e instanceof FormulaError)) throw e;
	}
	return out;
}

// ---------------------------------------------------------------------------
// Keeping formulas right as rows and columns move

export type Shift =
	/** `at`, `a` and `b` count data rows, or columns, from 0. */
	| { what: 'row' | 'column'; insert: number }
	| { what: 'row' | 'column'; remove: number }
	| { what: 'row' | 'column'; swap: [number, number] };

/**
 * One `#+TBLFM` line's formulas after a change to its table, as
 * `org-table-fix-formulas` does it. (A formula whose own field, row or column
 * is gone goes with it; for some, like `@>$4=…`, Emacs leaves a broken one.)
 */
export function shiftFormulas(text: string, change: Shift): string {
	const key = change.what === 'row' ? '@' : '$';
	const remote = (at: number, s: string) =>
		[...s.matchAll(/remote\([^)]+?\)/g)].some((m) => at > m.index && at < m.index + m[0].length);
	let out = text;
	if ('remove' in change) {
		const n = change.remove + 1;
		const own = new RegExp(
			key === '$'
				? `(?:@[-+0-9<>I]+)?\\$${n} *=(?!=).*?(?:::|$)`
				: `@${n}(?:\\$[0-9<>]+)? *=(?!=).*?(?:::|$)`,
			'g',
		);
		// (The end of a range isn't a field of its own.)
		out = out.replace(own, (all, at: number) =>
			!all || text[at - 1] === '.' || remote(at, text) ? all : '',
		);
		out = out.replace(/::\s*$/, '');
	}
	const before = out;
	return out.replace(new RegExp(`\\${key}([0-9]+)`, 'g'), (all, digits: string, at: number) => {
		if (remote(at, before)) return all;
		const n = Number(digits);
		if ('swap' in change) {
			const [a, b] = change.swap;
			return n === a + 1 ? `${key}${b + 1}` : n === b + 1 ? `${key}${a + 1}` : all;
		}
		if ('insert' in change) return n > change.insert ? `${key}${n + 1}` : all;
		if (n === change.remove + 1) return `${key}INVALID`;
		return n > change.remove + 1 ? `${key}${n - 1}` : all;
	});
}
