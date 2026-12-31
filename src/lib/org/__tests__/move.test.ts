// Moving headings and list items, and sorting: by hand for the shape of the
// result, then against Emacs' own org-mode on generated outlines (where it's
// installed; CI installs it), byte for byte.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	applyChanges,
	canSort,
	moveListItem,
	moveSubtree,
	placeOf,
	sortSubtrees,
	type Moved,
	type SortKey,
} from '..';

const kw = { todoKeywords: ['TODO', 'NEXT'], doneKeywords: ['DONE', 'CANCELLED'] };
const now = '2026-06-15T12:00';
const done = (source: string, m: Moved | null) => (m ? applyChanges(source, m.changes) : null);
const move = (source: string, at: string, by: 1 | -1) =>
	done(source, moveSubtree(source, source.indexOf(at), by, kw));
const item = (source: string, at: string, by: 1 | -1) =>
	done(source, moveListItem(source, source.indexOf(at), by));
const sort = (source: string, parent: string | null, key: SortKey, reverse = false) =>
	done(
		source,
		sortSubtrees(source, parent === null ? null : source.indexOf(parent), key, {
			reverse,
			config: kw,
			now,
		}),
	);

describe('moving a heading', () => {
	const doc = 'Intro\n* A\na\n** A1\n\n* B\nb\n** B1\n** B2\n* C\n';
	it('takes everything under it past the next one of its level', () => {
		expect(move(doc, '* A\n', 1)).toBe('Intro\n* B\nb\n** B1\n** B2\n* A\na\n** A1\n\n* C\n');
		expect(move(doc, '* C\n', -1)).toBe('Intro\n* A\na\n** A1\n\n* C\n* B\nb\n** B1\n** B2\n');
	});
	it('works from anywhere in its text', () => {
		expect(move(doc, 'b\n**', -1)).toBe('Intro\n* B\nb\n** B1\n** B2\n* A\na\n** A1\n\n* C\n');
	});
	it('never leaves its parent', () => {
		expect(move(doc, '** B1', -1)).toBeNull();
		expect(move(doc, '** B2', 1)).toBeNull();
		expect(move(doc, '** A1', 1)).toBeNull();
		expect(move('Text\n', 'Text', 1)).toBeNull();
		expect(placeOf(doc, doc.indexOf('** B1'))).toEqual({ place: 1, of: 2 });
		expect(placeOf(doc, doc.indexOf('* C'))).toEqual({ place: 3, of: 3 });
		expect(placeOf(doc, 1)).toBeNull();
	});
	it('gives a last line without a newline one', () => {
		expect(move('* A\n* B', '* B', -1)).toBe('* B\n* A\n');
		expect(move('* A\r\n* B', '* A', 1)).toBe('* B\r\n* A\r\n');
	});
	it('says where the heading went', () => {
		for (const [at, by] of [
			['* A\n', 1],
			['* B\n', 1],
			['* B\n', -1],
			['* C\n', -1],
			['** B1', 1],
		] as const) {
			const m = moveSubtree(doc, doc.indexOf(at), by, kw)!;
			const next = applyChanges(doc, m.changes);
			expect(next.slice(m.at(doc.indexOf(at)))).toMatch(new RegExp(`^${at.replace(/\*/g, '\\*')}`));
			expect(m.at(0)).toBe(0);
		}
	});
	it('changes only the lines that move', () => {
		const m = moveSubtree(doc, doc.indexOf('** B1'), 1, kw)!;
		expect(m.changes).toHaveLength(1);
		expect(doc.slice(m.changes[0]!.from, m.changes[0]!.to)).toBe('** B1\n** B2\n');
	});
	it('takes no notice of stars inside a source block', () => {
		const src = '* A\n#+begin_src org\n* not one\n#+end_src\n* B\n';
		expect(move(src, '* A', 1)).toBe('* B\n* A\n#+begin_src org\n* not one\n#+end_src\n');
	});
});

describe('moving a list item', () => {
	const list = '1. one\n   - sub\n2. two\n\n3. three\n   more\n\nAfter\n';
	it('keeps the numbers in order and the blank lines in place', () => {
		expect(item(list, '1. one', 1)).toBe(
			'1. two\n2. one\n   - sub\n\n3. three\n   more\n\nAfter\n',
		);
		expect(item(list, '3. three', -1)).toBe(
			'1. one\n   - sub\n2. three\n   more\n\n3. two\n\nAfter\n',
		);
	});
	it('stays in its list', () => {
		expect(item(list, '1. one', -1)).toBeNull();
		expect(item(list, '3. three', 1)).toBeNull();
		expect(item(list, '- sub', 1)).toBeNull();
		expect(item(list, 'After', -1)).toBeNull();
		expect(item('- a\n\n\n- b\n', '- a', 1)).toBeNull();
	});
	it('keeps what’s under it lined up as numbers get longer', () => {
		const long = '9. nine\n   more\n10. ten\n    more\n';
		expect(item(long, '9. nine', 1)).toBe('9. ten\n   more\n10. nine\n    more\n');
	});
	it('leaves a last line without a newline as it was', () => {
		expect(item('- a\n- [X] b', '- a', 1)).toBe('- [X] b\n- a');
	});
	it('says where the item went', () => {
		for (const [at, by] of [
			['1. one', 1],
			['2. two', 1],
			['2. two', -1],
			['3. three', -1],
		] as const) {
			const m = moveListItem(list, list.indexOf(at) + 4, by)!;
			expect(applyChanges(list, m.changes).slice(m.at(list.indexOf(at) + 4))).toMatch(
				new RegExp(`^${at.slice(4)}`),
			);
		}
	});
});

describe('sorting', () => {
	const doc =
		'* P\ntext\n** DONE pear\n** apple :x:\nbody\n*** z\n** TODO [#A] Banana\n\n\n* Q\n** b\n';
	it('sorts what’s under a heading, by title', () => {
		expect(sort(doc, '* P', 'title')).toBe(
			'* P\ntext\n** apple :x:\nbody\n*** z\n** TODO [#A] Banana\n\n** DONE pear\n\n* Q\n** b\n',
		);
	});
	it('by state, priority and date', () => {
		const titles = (s: string | null) => s?.match(/^\*+ .*$/gm);
		expect(titles(sort(doc, '* P', 'todo'))?.slice(1, 5)).toEqual([
			'** TODO [#A] Banana',
			'** apple :x:',
			'*** z',
			'** DONE pear',
		]);
		expect(titles(sort(doc, '* P', 'priority'))?.[1]).toBe('** TODO [#A] Banana');
		const dated =
			'* a\nSCHEDULED: <2026-07-01 Wed>\n* b\n* c\nSCHEDULED: <2026-01-02 Fri 10:00>\n* d\nSCHEDULED: <2026-01-02 Fri 09:00>\n';
		expect(titles(sort(dated, null, 'scheduled'))).toEqual(['* d', '* c', '* b', '* a']);
		expect(titles(sort(dated, null, 'scheduled', true))).toEqual(['* a', '* b', '* c', '* d']);
	});
	it('reads a title without its markup', () => {
		expect(sort('* /zebra/\n* [[id:1][mole]]\n* =ant=\n', null, 'title')).toBe(
			'* =ant=\n* [[id:1][mole]]\n* /zebra/\n',
		);
	});
	it('won’t with one heading, or uneven levels', () => {
		expect(sort(doc, '* Q', 'title')).toBeNull();
		expect(canSort(doc, doc.indexOf('* Q'), kw)).toBe(false);
		expect(canSort(doc, null, kw)).toBe(true);
		expect(canSort('* P\n*** deep\n** up\n', 0, kw)).toBe(false);
	});
});

const hasEmacs = (() => {
	try {
		execFileSync('emacs', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

/** Repeatable random numbers. */
function random(seed: number) {
	let s = seed;
	return (n: number) => {
		s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
		return (s >> 8) % n;
	};
}

interface Case {
	text: string;
	/** 1-based character position. */
	at: number;
	op: string;
}
/** What Emacs makes of each case: the text, or `null` where it refuses. */
function emacs(cases: Case[]): (string | null)[] {
	const dir = mkdtempSync(join(tmpdir(), 'move-'));
	const file = (name: string) => join(dir, name);
	writeFileSync(file('in.json'), JSON.stringify(cases));
	writeFileSync(
		file('run.el'),
		`(require 'org) (require 'json)
(setq org-todo-keywords '((sequence "TODO" "NEXT" "|" "DONE" "CANCELLED")) make-backup-files nil)
(fset 'current-time (lambda () (encode-time 0 0 12 15 6 2026)))
(let* ((json-array-type 'list) (cases (json-read-file ${JSON.stringify(file('in.json'))})) (out nil))
  (dolist (c cases)
    (with-temp-buffer
      (insert (alist-get 'text c))
      (let ((org-inhibit-startup t)) (org-mode))
      (goto-char (alist-get 'at c))
      (push (condition-case nil
                (progn
                  (pcase (alist-get 'op c)
                    ("down" (org-move-subtree-down))
                    ("up" (org-move-subtree-up))
                    ("item-down" (org-move-item-down))
                    ("item-up" (org-move-item-up))
                    (key (org-sort-entries nil (string-to-char key))))
                  (buffer-substring-no-properties (point-min) (point-max)))
              (error nil))
            out)))
  (let ((coding-system-for-write 'utf-8))
    (with-temp-file ${JSON.stringify(file('out.json'))} (insert (json-encode (vconcat (nreverse out)))))))
`,
	);
	execFileSync('emacs', ['--batch', '-Q', '-l', file('run.el')], {
		stdio: ['ignore', 'ignore', 'ignore'],
		env: { ...process.env, LC_ALL: 'C.UTF-8' },
	});
	return JSON.parse(readFileSync(file('out.json'), 'utf8')) as (string | null)[];
}

describe.skipIf(!hasEmacs)('the same as Emacs', () => {
	const WORDS = [
		'pear',
		'Apple',
		'fig',
		'Banana',
		'kiwi',
		'10 days',
		'2 days',
		'3.5 x',
		'-4',
		'plum',
	];
	function outlineText(r: (n: number) => number): string {
		const pick = <T>(list: readonly T[]) => list[r(list.length)]!;
		let out = r(3) ? '' : 'Before the first heading.\n';
		let level = 1;
		const count = 2 + r(9);
		for (let i = 0; i < count; i += 1) {
			level = i === 0 ? 1 : Math.max(1, Math.min(level + 1, level - 1 + r(3)));
			out += `${'*'.repeat(level)} ${pick(['', '', 'TODO ', 'NEXT ', 'DONE ', 'CANCELLED '])}${pick(['', '', '[#A] ', '[#C] '])}${pick(WORDS)}${pick(['', '', ' :tag:'])}\n`;
			if (!r(3))
				out += `${pick(['SCHEDULED', 'DEADLINE'])}: <2026-0${1 + r(9)}-1${r(9)} Mon${pick(['', ' 09:30', ' 14:00'])}>\n`;
			if (!r(4)) out += `${pick(['Text.', 'Seen [2026-02-11 Wed].', '- item', '  indented'])}\n`;
			out += '\n'.repeat(pick([0, 0, 0, 1, 2]));
		}
		return r(5) ? out : out.replace(/\n+$/, '');
	}

	it('moves headings', () => {
		const r = random(7);
		const cases: Case[] = [];
		for (let i = 0; i < 400; i += 1) {
			const text = outlineText(r);
			const heads = [...text.matchAll(/^\*+ /gm)].map((m) => m.index);
			cases.push({ text, at: heads[r(heads.length)]! + 1, op: r(2) ? 'down' : 'up' });
		}
		const theirs = emacs(cases);
		const moved = theirs.filter((t) => t !== null).length;
		expect(moved).toBeGreaterThan(100);
		expect(moved).toBeLessThan(400);
		cases.forEach((c, i) =>
			expect(
				done(c.text, moveSubtree(c.text, c.at - 1, c.op === 'down' ? 1 : -1, kw)),
				JSON.stringify(c),
			).toBe(theirs[i]),
		);
	}, 60_000);

	it('sorts headings', () => {
		const r = random(11);
		const KEYS: Record<string, SortKey> = {
			a: 'title',
			n: 'number',
			o: 'todo',
			p: 'priority',
			t: 'time',
			s: 'scheduled',
			d: 'deadline',
		};
		const cases: Case[] = [];
		while (cases.length < 500) {
			const text = outlineText(r);
			const heads = [...text.matchAll(/^\*+ /gm)].map((m) => m.index);
			const top = text.startsWith('Before') && !r(2);
			const at = top ? 0 : heads[r(heads.length)]!;
			// (Emacs reports nothing when there's one to sort, and sorts odd levels in part.)
			if (!canSort(text, top ? null : at, kw)) continue;
			const key = Object.keys(KEYS)[r(7)]!;
			cases.push({ text, at: at + 1, op: r(3) ? key : key.toUpperCase() });
		}
		const theirs = emacs(cases);
		cases.forEach((c, i) => {
			const key = c.op.toLowerCase();
			const parent = c.at === 1 && c.text.startsWith('Before') ? null : c.at - 1;
			const ours = done(
				c.text,
				sortSubtrees(c.text, parent, KEYS[key]!, { reverse: c.op !== key, config: kw, now }),
			);
			expect(ours, JSON.stringify(c)).toBe(theirs[i]);
		});
	}, 60_000);

	it('moves list items', () => {
		const r = random(23);
		const cases: Case[] = [];
		while (cases.length < 400) {
			const numbered = !r(2);
			// Long enough for the numbers to get a digit longer.
			const count = 2 + r(11);
			let text = r(2) ? 'Intro\n' : '';
			const gap = !r(3);
			for (let i = 0; i < count; i += 1) {
				const bullet = numbered ? `${i + 1}.` : '-';
				const pad = ' '.repeat(bullet.length + 1);
				text += `${bullet} ${r(3) ? '' : '[ ] '}item ${i}\n`;
				if (!r(3)) text += `${pad}more ${i}\n`;
				if (!r(3)) text += `${pad}- sub ${i}\n${pad}- sub b${i}\n`;
				if (gap) text += '\n';
			}
			if (r(2)) text += `${gap ? '' : '\n'}Paragraph.\n`;
			const items = [...text.matchAll(/^ *(?:-|\d+\.) .*/gm)];
			const chosen = items[r(items.length)]!;
			cases.push({ text, at: chosen.index + 1, op: r(2) ? 'item-down' : 'item-up' });
		}
		const theirs = emacs(cases);
		expect(theirs.filter((t) => t !== null).length).toBeGreaterThan(150);
		cases.forEach((c, i) => {
			expect(
				done(c.text, moveListItem(c.text, c.at - 1, c.op === 'item-down' ? 1 : -1)),
				JSON.stringify(c),
			).toBe(theirs[i]);
		});
	}, 60_000);
});
