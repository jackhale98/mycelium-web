/// Org table editing in the source editor, with org's keys: Tab and
/// Shift-Tab realign the table and move between fields (Tab past the last
/// field opens a new row), Enter moves down a row (opening one at the end
/// or before a rule), `|-` then Tab draws a rule, and M-arrows move rows and
/// columns, M-S-arrows insert and delete them. Formulas (`#+TBLFM`) follow
/// their rows and columns; `=…` in a field makes one for its column and
/// `:=…` one for the field, and C-c C-c works them all out. State commands,
/// so they're testable without a DOM.

import type { EditorState, StateCommand, Transaction } from '@codemirror/state';
import {
	deleteColumn,
	deleteRow,
	fieldAt,
	fieldName,
	fieldStart,
	formatTable,
	formulaContext,
	formulaFor,
	insertColumn,
	insertRow,
	isTableLine,
	moveColumn,
	moveRow,
	newTable,
	parseFormulas,
	recalculate,
	refsToRc,
	setFormula,
	shiftAll,
	tableAt,
	tableChanges,
	tableSource,
	tablesIn,
	type Shift,
	type TableBlock,
	type TableRow,
} from '$lib/org';

interface Here {
	table: TableBlock;
	/** Row index in the table, and field index in the row. */
	row: number;
	field: number;
}

/** The table, row and field under the cursor, or null outside a table. */
export function tableHere(state: EditorState): Here | null {
	const sel = state.selection.main;
	const line = state.doc.lineAt(sel.head);
	if (!isTableLine(line.text)) return null;
	const table = tableAt(state.doc.toString(), line.from);
	if (!table) return null;
	const row = state.doc.lineAt(table.from).number;
	const r = table.rows[line.number - row];
	const cells = r && !r.rule ? r.cells.length : 1;
	const f = fieldAt(line.text, sel.head - line.from);
	return { table, row: line.number - row, field: Math.max(0, Math.min(f, Math.max(0, cells - 1))) };
}

interface Next {
	rows: TableRow[];
	/** Where the cursor goes. */
	row: number;
	field: number;
	/** What happened to the rows or columns, for the formulas. */
	shift?: Shift | null;
	formulas?: string[];
	/** Work the formulas out. */
	work?: boolean;
}

/** Write rows back (aligned) over the table, its formulas too, and put the cursor at a field. */
function replace(
	state: EditorState,
	dispatch: ((tr: Transaction) => void) | undefined,
	table: TableBlock,
	next: Next,
) {
	const source = state.doc.toString();
	let formulas = next.formulas ?? tableSource(source, table.from)?.formulas ?? [];
	if (next.shift) formulas = shiftAll(formulas, next.shift);
	let { rows } = next;
	if (next.work && formulas[0]) {
		const r = recalculate(rows, parseFormulas(formulas[0]), formulaContext(source, table.from));
		if (!('error' in r)) rows = r.rows;
	}
	const lines = formatTable(rows, table.indent).split('\n');
	let at = table.from;
	for (let i = 0; i < Math.min(next.row, lines.length); i += 1) at += lines[i]!.length + 1;
	const target = lines[Math.min(next.row, lines.length - 1)] ?? '';
	const col = fieldStart(target, next.field) ?? target.length;
	dispatch?.(
		state.update({
			changes: tableChanges(source, table.from, rows, formulas),
			selection: { anchor: at + col },
			scrollIntoView: true,
			userEvent: 'input',
		}),
	);
	return true;
}

/** Leaving a field: `=…` typed in it becomes a formula, and a row marked `#` is worked out. */
function leave(state: EditorState, here: Here): Pick<Next, 'rows' | 'formulas' | 'work'> {
	const { table, row, field } = here;
	const { rows } = table;
	const r = rows[row]!;
	if (r.rule) return { rows };
	const asked = /^(:?)=(.*[^=])$/.exec((r.cells[field] ?? '').trim());
	if (!asked) return { rows, work: r.cells[0] === '#' };
	const scope = asked[1] ? 'field' : 'column';
	const formulas = tableSource(state.doc.toString(), table.from)?.formulas ?? [];
	const was = formulaFor(rows, parseFormulas(formulas[0] ?? ''), row, field, scope)?.lhs ?? null;
	const lhs = was ?? (asked[1] ? fieldName(rows, row, field) : `$${field + 1}`);
	const line = setFormula(formulas[0] ?? '', was, { lhs, rhs: refsToRc(asked[2]!.trim()) });
	return {
		rows: rows.with(row, { cells: r.cells.with(field, '') }),
		formulas: [line, ...formulas.slice(1)],
		work: true,
	};
}

/** How many rows that aren't rules come before `line`. */
const count = (rows: readonly TableRow[], line: number) =>
	rows.slice(0, line).filter((r) => !r.rule).length;

const width = (rows: readonly TableRow[]) =>
	Math.max(1, ...rows.flatMap((r) => (r.rule ? [] : [r.cells.length])));

/** Tab: realign, and go to the next field (a new row after the last one). */
export const nextField: StateCommand = ({ state, dispatch }) => {
	const here = tableHere(state);
	if (!here) return false;
	const { table } = here;
	const left = leave(state, here);
	let { rows } = left;
	const n = width(rows);
	let row = here.row;
	let field = rows[row]!.rule ? n : here.field + 1;
	if (field >= n) {
		field = 0;
		row += 1;
		while (row < rows.length && rows[row]!.rule) row += 1;
		if (row >= rows.length) {
			rows = insertRow(rows, rows.length);
			row = rows.length - 1;
		}
	}
	return replace(state, dispatch, table, { ...left, rows, row, field });
};

/** Shift-Tab: realign, and go to the previous field. */
export const previousField: StateCommand = ({ state, dispatch }) => {
	const here = tableHere(state);
	if (!here) return false;
	const { table } = here;
	const left = leave(state, here);
	const { rows } = left;
	let row = here.row;
	let field = here.field - 1;
	if (field < 0 || rows[row]!.rule) {
		row -= 1;
		while (row >= 0 && rows[row]!.rule) row -= 1;
		if (row < 0) return replace(state, dispatch, table, { ...left, row: here.row, field: 0 });
		field = width(rows) - 1;
	}
	return replace(state, dispatch, table, { ...left, row, field });
};

/** Enter: realign, and go down a row in the same column (opening a row when needed). */
export const nextRow: StateCommand = ({ state, dispatch }) => {
	const here = tableHere(state);
	if (!here) return false;
	const { table } = here;
	const left = leave(state, here);
	let { rows } = left;
	const below = here.row + 1;
	let shift: Shift | null = null;
	if (below >= rows.length || rows[below]!.rule) {
		shift = { what: 'row', insert: count(rows, below) };
		rows = insertRow(rows, below);
	}
	return replace(state, dispatch, table, { ...left, rows, shift, row: below, field: here.field });
};

const op =
	(fn: (h: Here) => Next | null): StateCommand =>
	({ state, dispatch }) => {
		const here = tableHere(state);
		if (!here) return false;
		const next = fn(here);
		if (!next) return true;
		return replace(state, dispatch, here.table, next);
	};

/** M-up / M-down: move the row. */
const rowBy = (by: -1 | 1) =>
	op((h) => {
		const { rows } = h.table;
		const to = h.row + by;
		if (to < 0 || to >= rows.length) return null;
		// (Formulas count rows without the rules.)
		const shift: Shift | null =
			rows[h.row]!.rule || rows[to]!.rule
				? null
				: { what: 'row', swap: [count(rows, h.row), count(rows, to)] };
		return { rows: moveRow(rows, h.row, by), row: to, field: h.field, shift };
	});
export const moveRowUp = rowBy(-1);
export const moveRowDown = rowBy(1);
/** M-left / M-right: move the column. */
const columnBy = (by: -1 | 1) =>
	op((h) => {
		const to = h.field + by;
		if (to < 0 || to >= width(h.table.rows)) return null;
		return {
			rows: moveColumn(h.table.rows, h.field, by),
			row: h.row,
			field: to,
			shift: { what: 'column', swap: [h.field, to] },
		};
	});
export const moveColumnLeft = columnBy(-1);
export const moveColumnRight = columnBy(1);
/** M-S-down: a new row above this one (org-table-insert-row); M-S-up: delete this row. */
export const insertRowAbove = op((h) => ({
	rows: insertRow(h.table.rows, h.row),
	row: h.row,
	field: h.field,
	shift: { what: 'row', insert: count(h.table.rows, h.row) },
}));
export const deleteThisRow = op((h) => {
	const { rows } = h.table;
	if (rows.length <= 1) return null;
	return {
		rows: deleteRow(rows, h.row),
		row: Math.min(h.row, rows.length - 2),
		field: h.field,
		shift: rows[h.row]!.rule ? null : { what: 'row', remove: count(rows, h.row) },
	};
});
/** M-S-right: a new column left of this one (org-table-insert-column); M-S-left: delete it. */
export const insertColumnHere = op((h) => ({
	rows: insertColumn(h.table.rows, h.field),
	row: h.row,
	field: h.field,
	shift: { what: 'column', insert: h.field },
}));
export const deleteThisColumn = op((h) => {
	if (width(h.table.rows) <= 1) return null;
	return {
		rows: deleteColumn(h.table.rows, h.field),
		row: h.row,
		field: Math.min(h.field, width(h.table.rows) - 2),
		shift: { what: 'column', remove: h.field },
	};
});

/**
 * C-c C-c in a table, or on a `#+TBLFM` line under one: realign it and work
 * its formulas out. `say` gets what couldn't be.
 */
export const recalculateHere =
	(say?: (why: string[]) => void): StateCommand =>
	({ state, dispatch }) => {
		const { head } = state.selection.main;
		const line = state.doc.lineAt(head);
		const source = state.doc.toString();
		const here = tableHere(state);
		let table = here?.table ?? null;
		let nth = 0;
		if (!table) {
			if (!/^[ \t]*#\+tblfm:/i.test(line.text)) return false;
			table = tablesIn(source).findLast((t) => t.to < line.from) ?? null;
			if (!table) return false;
			const last = state.doc.lineAt(tableSource(source, table.from)!.to).number;
			if (last < line.number) return false;
			// (Another line's formulas can be tried out this way, as in Emacs.)
			nth = tableSource(source, table.from)!.formulas.length - 1 - (last - line.number);
		}
		const { formulas } = tableSource(source, table.from)!;
		const list = parseFormulas(formulas[nth] ?? '');
		const r = recalculate(table.rows, list, formulaContext(source, table.from));
		if ('error' in r) say?.([`${r.error}.`]);
		else say?.(r.problems.map((p) => `${p.formula.rhs}: ${p.why}.`));
		const rows = 'error' in r ? table.rows : r.rows;
		if (here) return replace(state, dispatch, table, { rows, row: here.row, field: here.field });
		const changes = tableChanges(source, table.from, rows, formulas);
		if (changes.length) dispatch?.(state.update({ changes, userEvent: 'input' }));
		return true;
	};

/**
 * Insert a new table (a header row, a rule and two rows) on the cursor's
 * line if it's empty, else after it, with the cursor in the first field.
 */
export const insertTable: StateCommand = ({ state, dispatch }) => {
	const line = state.doc.lineAt(state.selection.main.head);
	const indent = /^[ \t]*/.exec(line.text)![0];
	const text = formatTable(newTable(3, 2), line.text.trim() ? '' : indent);
	const empty = !line.text.trim();
	const from = empty ? line.from : line.to;
	const insert = empty ? text : `\n${text}`;
	const start = empty ? line.from : line.to + 1;
	dispatch?.(
		state.update({
			changes: { from, to: empty ? line.to : from, insert },
			selection: { anchor: start + (fieldStart(text.split('\n')[0]!, 0) ?? 0) },
			scrollIntoView: true,
			userEvent: 'input',
		}),
	);
	return true;
};
