import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatTable, tablesIn } from '../table-edit';
import {
	columnLetters,
	formulaFields,
	formulaLines,
	parseFormulas,
	recalculate,
	refsToRc,
	shiftFormulas,
	writeFormula,
	type FormulaContext,
	type Shift,
} from '../table-formula';
import { askEmacs, hasEmacs, random } from './emacs';

const TABLES = readFileSync(
	new URL('../../../../tests/fixtures/emacs-tables/tables.txt', import.meta.url),
	'utf8',
)
	.trimEnd()
	.split('\n%%\n')
	.map((part) => part.split('\n=>\n') as [string, string]);

/** A table in org text worked out: its rows, and what couldn't be. */
function work(text: string, settled = false) {
	const table = tablesIn(text)[0]!;
	const line = formulaLines(text, table)[0];
	const constants = new Map(
		[...(/^#\+CONSTANTS: *(.*)/m.exec(text)?.[1] ?? '').matchAll(/(\S+)=(\S+)/g)].map((m) => [
			m[1]!,
			m[2]!,
		]),
	);
	const context: FormulaContext = {
		constant: (name) => constants.get(name) ?? null,
		now: () => new Date(2026, 5, 15, 12),
	};
	const r = recalculate(table.rows, parseFormulas(line?.text ?? ''), context, { settled });
	return 'error' in r
		? { text: null, why: [r.error] }
		: { text: formatTable(r.rows), why: r.problems.map((p) => p.why) };
}
/** Just the last column's fields. */
const last = (text: string) =>
	work(text)
		.text!.split('\n')
		.filter((l) => !l.startsWith('|-'))
		.map((l) => l.split('|').at(-2)!.trim());

/** Works a table out until it settles, as `C-u C-u C-c *`; one that never does, once. */
const ASK = `(lambda (text)
  (with-temp-buffer
    (insert text "\\n")
    (let ((org-mode-hook nil)) (org-mode))
    (let* ((table (lambda () (goto-char (point-min)) (re-search-forward "^[ \\t]*|") (beginning-of-line)))
           (start (progn (funcall table) (org-table-align) (buffer-string))))
      (condition-case e
          (progn
            (condition-case settle
                (progn (funcall table) (org-table-recalculate 'iterate))
              (user-error
               (if (string-match-p "No convergence" (cadr settle))
                   (progn (erase-buffer) (insert start) (funcall table) (org-table-recalculate 'all))
                 (signal (car settle) (cdr settle)))))
            (funcall table)
            (org-table-align)
            (string-trim-right (buffer-substring-no-properties (org-table-begin) (org-table-end))))
        (error (format "ERR %s" (error-message-string e)))))))`;

describe('tables, as Emacs works them out', () => {
	it('gives what Emacs gives, or says why not', () => {
		const wrong: string[] = [];
		let same = 0;
		for (const [text, want] of TABLES) {
			const { text: got, why } = work(text);
			if (got === want && !why.length) same += 1;
			// (Where Emacs stops at a mistake, what's right is still worked out.)
			else if (!why.length) wrong.push(`${text}\n--- ours\n${got}\n--- Emacs\n${want}`);
		}
		expect(wrong).toEqual([]);
		expect(same).toBeGreaterThanOrEqual(45);
	});
	it('keeps what can’t be worked out here, and says why', () => {
		const lisp = "| 1 | 9 |\n#+TBLFM: $2='(+ $1 1)";
		expect(work(lisp)).toEqual({
			text: '| 1 | 9 |',
			why: ['It’s an Emacs Lisp formula, which only Emacs can work out'],
		});
		const words = work('| tea | 9 | |\n#+TBLFM: $2=$1+1::$3=2*4');
		expect(words.text).toBe('| tea | 9 | 8 |');
		expect(words.why).toHaveLength(1);
		expect(work('| 1 | 9 |\n#+TBLFM: $2=$nobody').why).toEqual([
			'Nothing here is called “$nobody”',
		]);
	});
	it('stops at two formulas for one place', () => {
		expect(work('| 1 | |\n#+TBLFM: $2=$1::$2=$1+1')).toEqual({
			text: null,
			why: ['There are two formulas for $2'],
		});
	});
	it('leaves the header alone, and lets a field’s formula win over its column’s', () => {
		expect(last('| n | x |\n|---+---|\n| 1 | |\n| 2 | |\n#+TBLFM: $2=$1*2::@3$2=50')).toEqual([
			'x',
			'2',
			'50',
		]);
	});
	it('a table that never settles isn’t changed when it should be settled', () => {
		const text = '| 1 |\n#+TBLFM: $1=$1+1';
		expect(work(text).text).toBe('| 2 |');
		expect(work(text, true).text).toBe('| 1 |');
	});
	it('takes numbers from other tables', () => {
		const rows = tablesIn('| 3 |\n| 4 |')[0]!.rows;
		const table = tablesIn('| |')[0]!.rows;
		const r = recalculate(table, parseFormulas('$1=vsum(remote(other, @1$1..@2$1))'), {
			remote: (name) => (name === 'other' ? rows : null),
		});
		expect('rows' in r && formatTable(r.rows)).toBe('| 7 |');
	});
});

describe.skipIf(!hasEmacs)('tables, next to Emacs', () => {
	it('the recorded answers are still its answers', () => {
		const theirs = askEmacs(
			TABLES.map((t) => t[0]),
			'',
			ASK,
		);
		// (Its quotes in messages depend on the locale.)
		const plain = (t: string) => t.replace(/[‘`']/g, '’');
		expect(theirs.map(plain)).toEqual(TABLES.map((t) => plain(t[1])));
	}, 60_000);

	/** A sensible table: numbers or times, a header, maybe totals, one to three formulas. */
	function table(r: (n: number) => number): string {
		const pick = <T>(list: readonly T[]) => list[r(list.length)]!;
		const columns = 2 + r(3);
		const body = 2 + r(4);
		const times = !r(4);
		const cell = () => {
			if (!r(10)) return '';
			if (times) return `${r(20)}:${String(r(60)).padStart(2, '0')}`;
			return r(2) ? String(r(250) - 50) : ((r(30000) - 2000) / 100).toFixed(2);
		};
		const line = (f: (i: number) => string) =>
			`| ${Array.from({ length: columns }, (_, i) => f(i)).join(' | ')} |`;
		const total = r(2);
		const rows = [line((i) => `h${i}`), '|-|', ...Array.from({ length: body }, () => line(cell))];
		if (total)
			rows.push(
				'|-|',
				line(() => ''),
			);
		const col = () => pick([`$${1 + r(columns)}`, `$${1 + r(columns)}`, '$<', '$>', '$-1']);
		const row = () => pick([`@${2 + r(body)}`, '@>', '@>>', '@<<', '@I+1']);
		const field = () => pick([col, col, () => row() + `$${1 + r(columns)}`])();
		const range = () =>
			pick([
				() => '@I..@II',
				() => '@2..@>',
				() => `$1..$${columns}`,
				() => `@I..@${1 + body}`,
				() => `@2$1..@3$${columns}`,
			])();
		const expr = (deep = 0): string => {
			const x = r(10);
			if (deep > 1 || x < 3) return field();
			if (x < 6) return `${expr(deep + 1)}${pick(['+', '-', '*', '/', ' + '])}${expr(deep + 1)}`;
			if (x < 9)
				return `${pick(['vsum', 'vmean', 'vmin', 'vmax', 'vcount', 'vmedian'])}(${range()})`;
			return pick([
				`round(${field()},1)`,
				`if(${field()}>${field()},1,2)`,
				`abs(${field()})`,
				'@#',
			]);
		};
		const mode = () =>
			times ? pick([';T', ';t', ';U']) : pick(['', '', ';N', ';%.2f', ';E', ';%.1f']);
		const side = () =>
			pick([`$${1 + r(columns)}`, '$>', `@>$${1 + r(columns)}`, `@${2 + r(body)}$1`]);
		const list = Array.from({ length: 1 + r(2) }, () => `${side()}=${expr()}${mode()}`);
		return `${rows.join('\n')}\n#+TBLFM: ${list.join('::')}`;
	}
	it('agrees on random tables', () => {
		const r = random(5);
		const texts = Array.from({ length: 160 }, () => table(r));
		const theirs = askEmacs(texts, '', ASK);
		const wrong: string[] = [];
		let same = 0;
		texts.forEach((text, i) => {
			const { text: got, why } = work(text);
			if (got === theirs[i]) same += 1;
			else if (!why.length && !theirs[i]!.startsWith('ERR'))
				wrong.push(`${text}\n--- ours\n${got}\n--- Emacs\n${theirs[i]}`);
		});
		expect(wrong).toEqual([]);
		expect(same).toBeGreaterThan(110);
	}, 60_000);
});

describe('formulas as text', () => {
	it('reads and writes a #+TBLFM line', () => {
		const list = parseFormulas('#+TBLFM: $2=$1+1 :: @>$2=vsum(@I..@II);%.2f');
		expect(list.map((f) => [f.lhs, f.rhs])).toEqual([
			['$2', '$1+1'],
			['@>$2', 'vsum(@I..@II);%.2f'],
		]);
		expect(list.map(writeFormula)).toEqual(['$2=$1+1', '@>$2=vsum(@I..@II);%.2f']);
	});
	it('takes spreadsheet names for fields', () => {
		expect(refsToRc('B2*C&')).toBe('@2$2*$3');
		expect([1, 26, 27, 703].map(columnLetters)).toEqual(['A', 'Z', 'AA', 'AAA']);
	});
	it('knows which fields a formula fills', () => {
		const { rows } = tablesIn('| a | b |\n|---+---|\n| 1 | |\n| 2 | |')[0]!;
		const fields = formulaFields(rows, parseFormulas('$2=$1::@>$1=5'), {});
		expect([...fields.keys()].sort()).toEqual(['2,1', '3,0', '3,1']);
	});
});

describe('formulas follow their rows and columns', () => {
	it('moves, adds and removes', () => {
		const f = '$3=$1*$2::@>$3=vsum(@2..@-1)';
		expect(shiftFormulas(f, { what: 'column', swap: [0, 2] })).toBe('$1=$3*$2::@>$1=vsum(@2..@-1)');
		expect(shiftFormulas(f, { what: 'column', insert: 1 })).toBe('$4=$1*$3::@>$4=vsum(@2..@-1)');
		expect(shiftFormulas(f, { what: 'row', insert: 1 })).toBe('$3=$1*$2::@>$3=vsum(@3..@-1)');
		expect(shiftFormulas('@10$2=1::@2$2=3', { what: 'row', remove: 9 })).toBe('@2$2=3');
	});
	it('takes a formula away with its field, row or column', () => {
		const remove = (f: string, what: 'row' | 'column', n: number) =>
			shiftFormulas(f, { what, remove: n });
		expect(remove('$1=5::@>$4=vsum(@2..@-1)', 'column', 3)).toBe('$1=5');
		expect(remove('@>$4=vsum(@2..@-1)::$1=5', 'column', 3)).toBe('$1=5');
		expect(remove('@2=7::$1=5', 'row', 1)).toBe('$1=5');
		expect(remove('$1=if($4==2,1,$4)', 'column', 3)).toBe('$1=if($INVALID==2,1,$INVALID)');
		expect(remove('@1$1..@2$4=0', 'column', 3)).toBe('@1$1..@2$INVALID=0');
	});
	it('says so where the column a formula reads is gone', () => {
		expect(shiftFormulas('$3=$1*$2', { what: 'column', remove: 1 })).toBe('$2=$1*$INVALID');
	});

	it.skipIf(!hasEmacs)(
		'the same as Emacs',
		() => {
			const T =
				'| a | b | c | d |\n|---+---+---+---|\n| 1 | 2 | 3 | 4 |\n| 5 | 6 | 7 | 8 |\n| 9 | 1 | 2 | 3 |\n';
			const lines = [
				'$2=$1+$3::$3=$2;N',
				'@2$2=@3$3::@>$4=vsum(@2..@-1)::$4=$2+remote(foo, @2$2)',
				'$1=$2',
				'$10=$1::$2=$10+$12::@10$2=@3$10',
				'$2=1 :: $3=2 :: @3$3=4',
			];
			/** The row a line is, rules aside. */
			const ROW = [0, -1, 1, 2, 3];
			const cases: { op: string; line: number; col: number; f: string; shift: Shift }[] = [];
			for (const f of lines) {
				for (const c of [0, 1, 2, 3]) {
					const add = (op: string, shift: Shift) =>
						cases.push({ op, line: 2, col: c + 1, f, shift });
					add('insert-column', { what: 'column', insert: c });
					add('delete-column', { what: 'column', remove: c });
					if (c > 0) add('move-column-left', { what: 'column', swap: [c, c - 1] });
					if (c < 3) add('move-column-right', { what: 'column', swap: [c, c + 1] });
				}
				for (const line of [0, 2, 3, 4]) {
					const r = ROW[line]!;
					const add = (op: string, shift: Shift) => cases.push({ op, line, col: 1, f, shift });
					add('insert-row', { what: 'row', insert: r });
					add('kill-row', { what: 'row', remove: r });
					if (r > 1) add('move-row-up', { what: 'row', swap: [r, r - 1] });
					if (r > 0 && r < 3) add('move-row-down', { what: 'row', swap: [r, r + 1] });
				}
			}
			const theirs = askEmacs(
				cases.map((c) => ({ ...c, text: `${T}#+TBLFM: ${c.f}` })),
				'',
				`(lambda (c)
  (with-temp-buffer
    (insert (alist-get 'text c) "\\n") (let ((org-mode-hook nil)) (org-mode))
    (goto-char (point-min)) (forward-line (alist-get 'line c)) (org-table-goto-column (alist-get 'col c))
    (condition-case nil
        (progn (funcall (intern (concat "org-table-" (alist-get 'op c))))
               (goto-char (point-min)) (re-search-forward "^#\\\\+TBLFM: *")
               (buffer-substring-no-properties (point) (line-end-position)))
      (error "ERR"))))`,
			);
			// (Emacs leaves a stray "::" where it takes the last formula away, and a
			// broken formula for the last row's field of a removed column.)
			const tidy = (s: string) =>
				s
					.replace(/@>\$INVALID=.*?(?:::|$)/, '')
					.replace(/(?: *:: *)+$/, '')
					.trim();
			const wrong = cases.flatMap((c, i) => {
				const ours = shiftFormulas(c.f, c.shift);
				return tidy(ours) === tidy(theirs[i]!) || theirs[i] === 'ERR'
					? []
					: [`${c.op} ${JSON.stringify(c.shift)} ${c.f}: ${ours}, not ${theirs[i]}`];
			});
			expect(wrong).toEqual([]);
		},
		60_000,
	);
});
