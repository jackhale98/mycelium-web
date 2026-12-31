import { describe, expect, it } from 'vitest';
import { tablesIn } from '../table-edit';
import { parseFormulas } from '../table-formula';
import {
	fieldName,
	formulaContext,
	formulaFor,
	formulaScope,
	quickFormula,
	recalculateTable,
	setFormula,
	tableChanges,
	tableSource,
} from '../table-source';
import { applyChanges } from '../text';

const rowsOf = (text: string) => tablesIn(text)[0]!.rows;
/** Work out the first table of a text, and give the whole text back. */
function work(text: string) {
	const r = recalculateTable(text, text.indexOf('|'));
	return r && 'changes' in r ? applyChanges(text, r.changes) : r;
}

const SHOP = `| Item  | N | Price | Total |
|-------+---+-------+-------|
| Bread | 4 |  2.50 |       |
| Wine  | 6 |  8.25 |       |
|-------+---+-------+-------|
| Sum   |   |       |       |`;

describe('a table and its formulas in a file', () => {
	it('are read together', () => {
		const text = `Text\n${SHOP}\n#+TBLFM: $4=$2*$3\n#+tblfm: $4=1\nMore`;
		const t = tableSource(text, text.indexOf('Wine'))!;
		expect(t.formulas).toEqual(['$4=$2*$3', '$4=1']);
		expect(text.slice(t.to)).toBe('\nMore');
		expect(tableSource(text, 0)).toBeNull();
	});
	it('are worked out in place, touching nothing else', () => {
		const text = `* Head\n\n${SHOP}\n#+TBLFM: @>$4=vsum(@I..@II);%.2f::$4=$2*$3;%.2f\n\nAfter   \n`;
		expect(work(text)).toBe(
			text
				.replace('| Bread | 4 |  2.50 |       |', '| Bread | 4 |  2.50 | 10.00 |')
				.replace('| Wine  | 6 |  8.25 |       |', '| Wine  | 6 |  8.25 | 49.50 |')
				.replace('| Sum   |   |       |       |', '| Sum   |   |       | 59.50 |'),
		);
	});
	it('keep Windows line endings and indentation', () => {
		const text = '  | 1 |  |\r\n  | 2 |  |\r\n  #+TBLFM: $2=$1*2\r\nEnd\r\n';
		expect(work(text)).toBe('  | 1 | 2 |\r\n  | 2 | 4 |\r\n  #+TBLFM: $2=$1*2\r\nEnd\r\n');
	});
	it('without formulas there’s nothing to work out', () => {
		expect(work('| 1 |\n')).toBeNull();
		expect(work('| 1 | |\n#+TBLFM: $2=1::$2=2\n')).toEqual({
			error: 'There are two formulas for $2',
		});
	});
	it('a first formula gets its line; the last one takes it away', () => {
		const text = '  | 1 |\r\nEnd';
		const rows = rowsOf(text);
		const one = applyChanges(text, tableChanges(text, 2, rows, ['$1=2']));
		expect(one).toBe('  | 1 |\r\n  #+TBLFM: $1=2\r\nEnd');
		expect(applyChanges(one, tableChanges(one, 2, rows, ['']))).toBe(text);
	});
	it('an emptied line stays while another follows, so that one doesn’t take over', () => {
		const text = '| 1 |\n#+TBLFM: $1=2\n#+TBLFM: $1=3';
		expect(applyChanges(text, tableChanges(text, 0, rowsOf(text), ['', '$1=3']))).toBe(
			'| 1 |\n#+TBLFM:\n#+TBLFM: $1=3',
		);
		expect(tableChanges(text, 0, rowsOf(text), ['$1=2', '$1=3'])).toEqual([]);
	});
	it('can name constants, properties and other tables', () => {
		const text = `#+CONSTANTS: vat=0.2 pi=3
#+PROPERTY: Rate 7
* Trip
:PROPERTIES:
:Budget: 100
:END:
** Costs
#+NAME: other
| 5 |
| 6 |

| | | | |
#+TBLFM: $1=$vat*10::$2=$PROP_Budget+1::$3=vsum(remote(other,@1$1..@2$1))::$4=$PROP_Rate`;
		const at = text.indexOf('| | |');
		const r = recalculateTable(text, at)!;
		expect('changes' in r && applyChanges(text, r.changes)).toContain('| 2. | 101 | 11 | 7 |');
		const context = formulaContext(text, at);
		expect(context.constant?.('nothing')).toBeNull();
		const added = '#+PROPERTY: x 1\n#+PROPERTY: x 2\n#+PROPERTY: x+ 3\n| |';
		expect(formulaContext(added, added.length - 1).constant?.('PROP_X')).toBe('2 3');
		expect(context.remote?.('nowhere')).toBeNull();
	});
});

describe('changing one formula', () => {
	it('adds it where Emacs keeps it, and leaves the others as written', () => {
		const next = (lhs: string, rhs: string) => ({ lhs, rhs });
		expect(setFormula('', null, next('$4', '$2*$3'))).toBe('$4=$2*$3');
		expect(setFormula('$4 = $2*$3', null, next('@>$4', 'vsum(@I..@II)'))).toBe(
			'@>$4=vsum(@I..@II)::$4 = $2*$3',
		);
		expect(setFormula('$2=1::$4=2::$5=3', '$4', next('$4', '9'))).toBe('$2=1::$4=9::$5=3');
		expect(setFormula('$2=1::$4=2', '$2', null)).toBe('$4=2');
		expect(setFormula("$2='(foo)::$4=2", '$4', null)).toBe("$2='(foo)");
	});
	it('finds the one that fills a field', () => {
		const rows = rowsOf(SHOP);
		const list = parseFormulas('@>$4=vsum(@I..@II)::$4=$2*$3');
		const lhs = (line: number, column: number, scope: 'field' | 'column') =>
			formulaFor(rows, list, line, column, scope)?.lhs;
		expect(lhs(5, 3, 'field')).toBe('@>$4');
		expect(lhs(2, 3, 'column')).toBe('$4');
		expect(lhs(2, 3, 'field')).toBeUndefined();
		expect(lhs(2, 1, 'column')).toBeUndefined();
	});
	it('a total under a rule is for itself; other fields for their column', () => {
		const rows = rowsOf(SHOP);
		expect(formulaScope(rows, 5)).toBe('field');
		expect(formulaScope(rows, 2)).toBe('column');
		expect(formulaScope(rowsOf('| a |\n|---|\n| 1 |'), 2)).toBe('column');
		expect(fieldName(rows, 5, 3)).toBe('@>$4');
		expect(fieldName(rows, 2, 0)).toBe('@2$1');
	});
});

describe('ready-made formulas', () => {
	const quick = (text: string, line: number, column: number, fn: 'vsum' | 'vmean' | 'vcount') => {
		const rows = rowsOf(text);
		return quickFormula(rows, line, column, formulaScope(rows, line), fn);
	};
	it('add up what’s above a total, with the decimals it has', () => {
		expect(quick(SHOP, 5, 2, 'vsum')).toBe('vsum(@I..@II);%.2f');
		expect(quick(SHOP, 5, 1, 'vsum')).toBe('vsum(@I..@II)');
		expect(quick(SHOP, 5, 1, 'vmean')).toBe('vmean(@I..@II);%.1f');
		expect(quick(SHOP, 5, 2, 'vcount')).toBe('vcount(@I..@II)');
	});
	it('or the numbers to the left, for a column', () => {
		const marks = '| Who | Maths | Art | Mean |\n|---|\n| Ann | 7 | 8 | |\n| Bob | 5 | | |';
		expect(quick(marks, 2, 3, 'vmean')).toBe('vmean($2..$3);%.1f');
		expect(quick('| a | |', 0, 1, 'vsum')).toBe('vsum($<..$-1)');
	});
	it('add times as times', () => {
		expect(quick('| h |\n|---|\n| 1:30 |\n| 0:45 |\n|---|\n| |', 5, 0, 'vsum')).toBe(
			'vsum(@I..@II);T',
		);
	});
});
