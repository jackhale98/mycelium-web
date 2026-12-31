/// Tables in the editor on a touch screen. Their source is too wide for a
/// phone and wraps into nonsense, so (in live preview, away from the cursor)
/// a table shows as one, scrolling sideways, and a tap edits it in the table
/// sheet.

import { EditorSelection, StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { analyseTable, inlineSpans, tablesIn, type TableBlock } from '$lib/org';
import { redecorate } from './redecorate';

/** A field's text with its links and emphasis shown, not spelled out. */
function fill(el: HTMLElement, text: string) {
	let at = 0;
	const plain = (to: number) => {
		if (to > at) el.append(text.slice(at, to));
		at = Math.max(at, to);
	};
	for (const span of inlineSpans(text)) {
		if (span.from < at) continue;
		plain(span.from);
		at = span.to;
		if (span.kind === 'markup' || span.kind === 'link-markup') continue;
		const part = document.createElement('span');
		part.className = `cm-org-${span.kind}`;
		part.textContent = text.slice(span.from, span.to);
		el.append(part);
	}
	plain(text.length);
}

class TableWidget extends WidgetType {
	constructor(
		readonly text: string,
		readonly table: TableBlock,
		readonly open: (view: EditorView, pos: number) => void,
	) {
		super();
	}
	override eq(other: TableWidget) {
		return other.text === this.text;
	}
	override get estimatedHeight() {
		return this.table.rows.filter((r) => !r.rule).length * 38 + 54;
	}
	toDOM(view: EditorView) {
		const { rows } = this.table;
		const layout = analyseTable(rows);
		const box = document.createElement('div');
		box.className = 'cm-org-shown-table';
		const scroll = document.createElement('div');
		scroll.className = 'cm-org-table-scroll';
		const table = document.createElement('table');
		const row = (parent: HTMLElement, i: number, tag: 'th' | 'td') => {
			const r = rows[i]!;
			const tr = document.createElement('tr');
			layout.columns.forEach((c, k) => {
				const cell = document.createElement(tag);
				if (layout.align[k] !== 'left') cell.className = `cm-org-cell-${layout.align[k]}`;
				fill(cell, r.rule ? '' : (r.cells[c] ?? '').trim());
				tr.append(cell);
			});
			parent.append(tr);
		};
		if (layout.head.length) {
			const head = document.createElement('thead');
			for (const i of layout.head) row(head, i, 'th');
			table.append(head);
		}
		for (const group of layout.groups) {
			const body = document.createElement('tbody');
			for (const i of group) row(body, i, 'td');
			table.append(body);
		}
		scroll.append(table);
		const edit = document.createElement('button');
		edit.type = 'button';
		edit.className = 'cm-org-table-edit';
		edit.textContent = 'Edit table';
		box.append(scroll, edit);
		// The keyboard stays as it is; a tap anywhere on the table edits it.
		box.addEventListener('mousedown', (e) => e.preventDefault());
		box.addEventListener('click', (e) => {
			e.preventDefault();
			this.open(view, view.posAtDOM(box));
		});
		return box;
	}
	override ignoreEvent() {
		return true;
	}
}

interface Tables {
	found: { text: string; table: TableBlock }[];
	decorations: DecorationSet;
}

const field = (live: () => boolean, open: (view: EditorView, pos: number) => void) => {
	const read = (state: EditorState) => {
		const source = state.doc.toString();
		return tablesIn(source).map((table) => ({ text: source.slice(table.from, table.to), table }));
	};
	const draw = (state: EditorState, found: Tables['found']) =>
		live()
			? Decoration.set(
					found
						// (The cursor's own table shows its source, so nothing is typed unseen.)
						.filter(({ table: t }) =>
							state.selection.ranges.every((r) => r.to < t.from || r.from > t.to),
						)
						.map(({ text, table }) =>
							Decoration.replace({
								widget: new TableWidget(text, table, open),
								block: true,
							}).range(table.from, table.to),
						),
				)
			: Decoration.none;
	return StateField.define<Tables>({
		create(state) {
			const found = read(state);
			return { found, decorations: draw(state, found) };
		},
		update(value, tr) {
			if (!tr.docChanged && !tr.selection && !tr.effects.some((e) => e.is(redecorate)))
				return value;
			const found = tr.docChanged ? read(tr.state) : value.found;
			return { found, decorations: draw(tr.state, found) };
		},
		provide: (f) => EditorView.decorations.from(f, (v) => v.decorations),
	});
};

/** Show tables as tables, with `open` to edit the one at a position. */
export const tableView = (
	live: () => boolean,
	open: (view: EditorView, pos: number) => void,
): Extension => field(live, open);

/** A cursor position outside any table, as near to `pos` as there is (else `pos`). */
export function besideTable(state: EditorState, pos: number): number {
	const t = tablesIn(state.doc.toString()).find((x) => x.from <= pos && pos <= x.to);
	if (!t) return pos;
	if (t.to < state.doc.length) return t.to + 1;
	return t.from > 0 ? t.from - 1 : pos;
}

/** Take the cursor out of the table it's in, so the table shows as one. */
export function leaveTable(view: EditorView) {
	const { head } = view.state.selection.main;
	const at = besideTable(view.state, head);
	if (at !== head) view.dispatch({ selection: EditorSelection.cursor(at) });
}
