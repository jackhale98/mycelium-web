import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
	deleteThisColumn,
	deleteThisRow,
	insertColumnHere,
	insertTable,
	insertRowAbove,
	moveColumnRight,
	moveRowDown,
	moveRowUp,
	nextField,
	nextRow,
	previousField,
	recalculateHere,
} from './table-commands';

/** Run a command on `text`; `¦` marks the cursor (tables use `|` themselves). */
function exec(cmd: StateCommand, text: string): string | false {
	const at = text.indexOf('¦');
	let state = EditorState.create({
		doc: text.replace('¦', ''),
		selection: EditorSelection.cursor(at),
	});
	if (!cmd({ state, dispatch: (tr) => (state = tr.state) })) return false;
	const doc = state.doc.toString();
	const head = state.selection.main.head;
	return doc.slice(0, head) + '¦' + doc.slice(head);
}

describe('table keys', () => {
	it('Tab aligns and moves to the next field, then the next row', () => {
		expect(exec(nextField, '|Name¦|Phone|\n')).toBe('| Name | ¦Phone |\n');
		expect(exec(nextField, '| a | b¦ |\n| c | d |\n')).toBe('| a | b |\n| ¦c | d |\n');
	});
	it('Tab after the last field opens a new row', () => {
		expect(exec(nextField, '| a | b¦ |\nText')).toBe('| a | b |\n| ¦  |   |\nText');
	});
	it('`|-` then Tab draws a rule and moves on', () => {
		expect(exec(nextField, '| Name | Phone |\n|-¦\n')).toBe(
			'| Name | Phone |\n|------+-------|\n| ¦     |       |\n',
		);
	});
	it('Tab skips rules, and lands on the text of right-aligned numbers', () => {
		expect(exec(nextField, '| x¦ |\n|---|\n| 123 |\n| 4 |\n')).toBe(
			'|   x |\n|-----|\n| ¦123 |\n|   4 |\n',
		);
	});
	it('Shift-Tab goes back, across rows', () => {
		expect(exec(previousField, '| a | b |\n| ¦c | d |\n')).toBe('| a | ¦b |\n| c | d |\n');
		expect(exec(previousField, '| ¦a | b |\n')).toBe('| ¦a | b |\n');
	});
	it('Enter goes down a column, opening a row at the end or before a rule', () => {
		expect(exec(nextRow, '| a | b¦ |\n| c | d |\n')).toBe('| a | b |\n| c | ¦d |\n');
		expect(exec(nextRow, '| a | b¦ |\n|---+---|\n')).toBe('| a | b |\n|   | ¦  |\n|---+---|\n');
	});
	it('M-arrows move rows and columns; M-S-arrows insert and delete', () => {
		expect(exec(moveRowDown, '| ¦a |\n| b |\n')).toBe('| b |\n| ¦a |\n');
		expect(exec(moveColumnRight, '| ¦a | b |\n')).toBe('| b | ¦a |\n');
		expect(exec(insertRowAbove, '| a |\n| ¦b |\n')).toBe('| a |\n| ¦  |\n| b |\n');
		expect(exec(deleteThisColumn, '| a | ¦b |\n')).toBe('| ¦a |\n');
	});
	it('inserts a new table on an empty line, or after the current one', () => {
		expect(exec(insertTable, 'Intro\n¦')).toBe(
			'Intro\n| ¦  |   |   |\n|---+---+---|\n|   |   |   |\n|   |   |   |',
		);
		expect(exec(insertTable, 'Intro¦')).toBe(
			'Intro\n| ¦  |   |   |\n|---+---+---|\n|   |   |   |\n|   |   |   |',
		);
	});
	it('does nothing outside a table', () => {
		expect(exec(nextField, 'plain ¦text')).toBe(false);
	});
});

describe('formulas in the editor', () => {
	const T = '| 1 | 2 | 3 |\n| 4 | 5 | 9 |\n';
	it('C-c C-c works the table out and keeps the cursor in its field', () => {
		expect(exec(recalculateHere(), '| 1 | 2¦ | |\n| 4 | 5 | |\n#+TBLFM: $3=$1+$2\nEnd')).toBe(
			'| 1 | ¦2 | 3 |\n| 4 | 5 | 9 |\n#+TBLFM: $3=$1+$2\nEnd',
		);
	});
	it('and from the formula line, whose own formulas it uses', () => {
		const text = '| 1 | |\n#+TBLFM: $2=$1+1\n#+TBLFM: $2=$1+5';
		expect(exec(recalculateHere(), `${text}¦`)).toBe(
			'| 1 | 6 |\n#+TBLFM: $2=$1+1\n#+TBLFM: $2=$1+5¦',
		);
		expect(exec(recalculateHere(), text.replace('+1', '+1¦'))).toContain('| 1 | 2 |');
	});
	it('elsewhere it’s someone else’s key', () => {
		expect(exec(recalculateHere(), '- [ ] item¦\n')).toBe(false);
		expect(exec(recalculateHere(), '| 1 |\n\nText\n#+TBLFM: $1=2¦')).toBe(false);
	});
	it('says what it couldn’t work out', () => {
		let said: string[] = [];
		const run = recalculateHere((why) => (said = why));
		exec(run, "| ¦1 | |\n#+TBLFM: $2='(foo)");
		expect(said).toEqual(["'(foo): It’s an Emacs Lisp formula, which only Emacs can work out."]);
		exec(run, '| ¦1 | |\n#+TBLFM: $2=1::$2=2');
		expect(said).toEqual(['There are two formulas for $2.']);
		exec(run, '| ¦1 | |\n#+TBLFM: $2=1');
		expect(said).toEqual([]);
	});
	it('`=…` in a field makes its column’s formula, `:=…` one for the field', () => {
		expect(exec(nextField, '| 1 | 2 | =$1+$2¦ |\n| 4 | 5 |  |\n')).toBe(
			'| 1 | 2 | 3 |\n| ¦4 | 5 | 9 |\n#+TBLFM: $3=$1+$2\n',
		);
		expect(exec(nextRow, `${T}| | | :=vsum(@1..@2)¦ |\n#+TBLFM: $1=$1`)).toContain(
			'#+TBLFM: @>$3=vsum(@1..@2)::$1=$1',
		);
	});
	it('but not verbatim text, or a rule', () => {
		expect(exec(nextField, '| =code=¦ | b |\n')).toBe('| =code= | ¦b |\n');
		expect(exec(nextField, '| == ¦ | b |\n')).toBe('| == | ¦b |\n');
	});
	it('a row marked # is worked out on leaving a field; others wait', () => {
		expect(exec(nextField, '| # | 4¦ | 2 |\n#+TBLFM: $3=$2*2')).toBe(
			'| # | 4 | ¦8 |\n#+TBLFM: $3=$2*2',
		);
		expect(exec(nextField, '|   | 4¦ | 2 |\n#+TBLFM: $3=$2*2')).toBe(
			'|   | 4 | ¦2 |\n#+TBLFM: $3=$2*2',
		);
	});
	it('formulas follow their rows and columns', () => {
		const f = '#+TBLFM: $3=$1-$2::@2$1=7';
		const after = (cmd: StateCommand) =>
			String(exec(cmd, `${T.replace('4', '¦4')}${f}`)).split('TBLFM: ')[1];
		expect(after(moveColumnRight)).toBe('$3=$2-$1::@2$2=7');
		expect(after(insertRowAbove)).toBe('$3=$1-$2::@3$1=7');
		expect(after(insertColumnHere)).toBe('$4=$2-$3::@2$2=7');
		expect(after(moveRowUp)).toBe('$3=$1-$2::@1$1=7');
		expect(after(deleteThisRow)).toBe('$3=$1-$2');
		expect(after(deleteThisColumn)).toBe('$2=$INVALID-$1');
	});
	it('rules aren’t counted, and moving past one changes no formula', () => {
		const text = '| a |\n|---|\n| ¦1 |\n| 2 |\n#+TBLFM: @2$1=5';
		expect(exec(moveRowDown, text)).toBe('| a |\n|---|\n| 2 |\n| ¦1 |\n#+TBLFM: @3$1=5');
		expect(exec(moveRowUp, text)).toBe('| a |\n| ¦1 |\n|---|\n| 2 |\n#+TBLFM: @2$1=5');
	});
});
