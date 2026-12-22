/// Every reader and edit takes headings from the same place (text.ts marks
/// the lines inside blocks), so an entry begins and ends where the index says.

import { describe, expect, it } from 'vitest';
import {
	appointmentsIn,
	applyChanges,
	archiveSubtree,
	captureItem,
	changeTodoState,
	clockEntries,
	clockIn,
	deleteSubtree,
	extractSubtree,
	getFileKeyword,
	insertCapture,
	outline,
	owningHeadline,
	refileAcross,
	runningClocks,
	scanFile,
	setFileTitle,
	splitLines,
	transcludedText,
	updateTodoCookies,
} from '..';

const NOTE = [
	'* TODO Notes [0/1]',
	'#+begin_src org',
	'* not a heading',
	'** TODO nor this',
	'<2026-12-24 Thu 10:00>',
	'#+end_src',
	'After the block.',
	'** TODO Child',
	'* Next',
	'',
].join('\n');
const titles = (source: string) => scanFile('a.org', source).headlines.map((h) => h.title);
const outlined = (source: string) =>
	outline(source).map((h) => source.slice(h.pos, h.lineEnd).replace(/^\*+ (?:TODO )?/, ''));

describe('stars inside a source or example block', () => {
	it('are no headings to the index, the outline or any edit', () => {
		expect(titles(NOTE)).toEqual(['Notes [0/1]', 'Child', 'Next']);
		expect(outlined(NOTE)).toEqual(titles(NOTE));
		expect(owningHeadline(NOTE, NOTE.indexOf('nor this'))?.title.value).toBe('Notes [0/1]');
		expect(applyChanges(NOTE, updateTodoCookies(NOTE, 0))).toBe(NOTE);
		expect(appointmentsIn(NOTE).size).toBe(0);
	});

	it('stay with their block when the entry is moved, archived, extracted or deleted', () => {
		const block = NOTE.slice(NOTE.indexOf('#+begin'), NOTE.indexOf('After'));
		expect(applyChanges(NOTE, deleteSubtree(NOTE, 0))).toBe('* Next\n');
		const moved = refileAcross(NOTE, 0, '* Target\n', 0)!;
		expect(applyChanges(NOTE, moved.source)).toBe('* Next\n');
		expect(applyChanges('* Target\n', moved.target)).toContain(block);
		const ctx = {
			now: { date: '2026-12-22', time: '13:05' },
			file: 'a.org',
			category: 'a',
			inheritedTags: [],
		};
		const archived = archiveSubtree(NOTE, 0, 'a.org', ctx, null)!;
		expect(archived.archiveText).toContain(`${block}After the block.\n** TODO Child\n`);
		expect(applyChanges(NOTE, archived.source)).toBe('* Next\n');
		const note = extractSubtree(NOTE, 0, 'new')!;
		expect(note.text).toContain(`${block}After the block.\n* TODO Child\n`);
	});

	it('stay with their block when something is captured, planned or logged there', () => {
		const now = { date: '2026-12-22', time: '13:05' };
		const src = '* Captured\n#+begin_example\n* bullet\n#+end_example\n* Next\n';
		expect(applyChanges(src, captureItem(src, 'New', now))).toBe(
			'* Captured\n#+begin_example\n* bullet\n#+end_example\n- [2026-12-22 Tue 13:05] New\n* Next\n',
		);
		expect(
			applyChanges(src, insertCapture(src, '* New', { type: 'entry', heading: 'Captured' })),
		).toBe('* Captured\n#+begin_example\n* bullet\n#+end_example\n** New\n* Next\n');
		// The logged note goes on the entry itself, wherever the cursor is.
		const at = src.indexOf('bullet');
		expect(applyChanges(src, clockIn(src, at, now))).toMatch(/^\* Captured\n:LOGBOOK:\nCLOCK: /);
		// A line in a block has no state to change.
		expect(
			changeTodoState(src, at, 'DONE', {
				config: { todoKeywords: ['TODO'], doneKeywords: ['DONE'] },
				now,
			}).text,
		).toBe(src);
	});

	it('count as the block they are in when transcluded', () => {
		const text = transcludedText(NOTE, { kind: 'subtree', offset: 0 }, {
			link: '',
			level: 2,
			onlyContents: false,
			noFirstHeading: false,
			exclude: [],
			lines: null,
			end: null,
			src: null,
		} as never)!;
		expect(text).toMatch(/^\*\* TODO Notes/);
		expect(text).toContain('\n* not a heading\n** TODO nor this\n');
		expect(text).toContain('\n*** TODO Child\n');
	});
});

describe('a block that is never closed', () => {
	const OPEN = [
		'#+begin_src',
		'#+title: Real title',
		'#+TODO: OPEN | SHUT',
		'* OPEN One',
		'#+begin_src sh',
		'echo',
		'* OPEN Two',
		':LOGBOOK:',
		'CLOCK: [2026-12-22 Tue 09:00]--[2026-12-22 Tue 10:00] =>  1:00',
		'CLOCK: [2026-12-22 Tue 11:00]',
		':END:',
		'<2026-12-24 Thu 10:00>',
		'#+begin_src sh',
		'* text',
		'#+end_src',
		'* OPEN Three',
		'#+begin_quote',
		'* OPEN Four',
		'',
	].join('\n');

	it('hides none of what follows it', () => {
		const index = scanFile('a.org', OPEN);
		expect(index.title).toBe('Real title');
		expect(index.headlines.map((h) => `${h.todo} ${h.title}`)).toEqual([
			'OPEN One',
			'OPEN Two',
			'OPEN Three',
			'OPEN Four',
		]);
		expect(outline(OPEN).map((h) => h.pos)).toEqual(index.headlines.map((h) => h.pos));
		expect(getFileKeyword(OPEN, 'TITLE')).toBe('Real title');
		const { keywords } = index;
		expect(clockEntries(OPEN, keywords).map((e) => [e.title, e.minutes])).toEqual([['Two', 60]]);
		expect(runningClocks(OPEN, keywords).map((e) => e.title)).toEqual(['Two']);
		expect(appointmentsIn(OPEN).get(OPEN.indexOf('* OPEN Two'))).toHaveLength(1);
	});

	it('is told from one whose end comes after a line of stars', () => {
		const src = '#+begin_example\n* bullet\n* bullet\n#+end_example\n* Heading\n';
		expect(titles(src)).toEqual(['Heading']);
		// The end belongs to the second block: the first never closed.
		const two = '#+begin_example\n* A\n#+begin_example\ntext\n#+end_example\n* B\n';
		expect(titles(two)).toEqual(['A', 'B']);
	});

	it('takes any number of them without slowing down', () => {
		const many = Array.from({ length: 20000 }, (_, i) => `#+begin_src\ntext ${i}`).join('\n');
		const start = performance.now();
		splitLines(`${many}\n* Heading\n`);
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

describe('keywords inside a block', () => {
	it('are not the file’s: renaming leaves them, and adds a title of its own', () => {
		const src = ':PROPERTIES:\n:ID: a\n:END:\n#+begin_src org\n#+title: Example\n#+end_src\nBody\n';
		expect(applyChanges(src, setFileTitle(src, 'New'))).toBe(
			':PROPERTIES:\n:ID: a\n:END:\n#+title: New\n#+begin_src org\n#+title: Example\n#+end_src\nBody\n',
		);
	});
});
