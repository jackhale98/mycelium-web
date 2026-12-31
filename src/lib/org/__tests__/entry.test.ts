import { describe, expect, it } from 'vitest';
import { applyChanges, checklistOf, getEntryText, setEntryText } from '../index';

const set = (source: string, text: string, at = 0) =>
	applyChanges(source, setEntryText(source, at, text));

const TASK = `* TODO Call Sam                                                        :phone:
SCHEDULED: <2026-10-20 Tue 09:00 +1w>
:PROPERTIES:
:ID:       abc
:END:
:LOGBOOK:
- State "DONE"       from "TODO"       [2026-10-13 Tue 09:10]
CLOCK: [2026-10-13 Tue 09:00]--[2026-10-13 Tue 09:10] =>  0:10
:END:

Ask about the invoice.
- [X] find it
- [ ] send it

** A child
Its text.
* Next
`;

describe("an entry's text", () => {
	it('is what follows its planning, drawers and records, up to the next heading', () => {
		expect(getEntryText(TASK, 0)).toBe('Ask about the invoice.\n- [X] find it\n- [ ] send it');
		expect(getEntryText('* A\n* B\n', 0)).toBe('');
		expect(getEntryText('Text\n* A\n', 0)).toBeNull();
	});

	it('leaves out clock lines and state notes logged outside a drawer', () => {
		const s =
			'* A\n- State "DONE"       from "TODO"       [2026-10-13 Tue] \\\\\n  went well\nCLOCK: [2026-10-13 Tue 09:00]\nMine.\n';
		expect(getEntryText(s, 0)).toBe('Mine.');
		expect(set(s, 'Mine, too.')).toBe(s.replace('Mine.', 'Mine, too.'));
	});

	it('changes only the lines that differ', () => {
		expect(set(TASK, 'Ask about the invoice.\n- [X] find it\n- [ ] send it')).toBe(TASK);
		expect(setEntryText(TASK, 0, 'Ask about the invoice.\n- [X] find it\n- [X] send it')).toEqual([
			{
				from: TASK.indexOf('- [ ] send it'),
				to: TASK.indexOf('- [ ] send it') + 13,
				insert: '- [X] send it',
			},
		]);
		expect(set(TASK, 'Ask about the invoice.\nToday.\n- [X] find it\n- [ ] send it')).toBe(
			TASK.replace('- [X] find it', 'Today.\n- [X] find it'),
		);
		expect(set(TASK, 'Ask about the invoice.\n- [X] find it\n- [ ] send it\nThanks.')).toBe(
			TASK.replace('- [ ] send it', '- [ ] send it\nThanks.'),
		);
		expect(set(TASK, 'Ask about the invoice.')).toBe(
			TASK.replace('\n- [X] find it\n- [ ] send it', ''),
		);
		expect(set(TASK, '- [X] find it\n- [ ] send it')).toBe(
			TASK.replace('Ask about the invoice.\n', ''),
		);
	});

	it('goes after the drawers when there was none, and can be taken away', () => {
		const bare = '* TODO A\nDEADLINE: <2026-10-20 Tue>\n:LOGBOOK:\n:END:\n* B\n';
		const noted = '* TODO A\nDEADLINE: <2026-10-20 Tue>\n:LOGBOOK:\n:END:\nA note.\n* B\n';
		expect(set(bare, 'A note.\n')).toBe(noted);
		expect(set(noted, '')).toBe(bare);
		expect(set('* A', 'A note.')).toBe('* A\nA note.');
	});

	it('keeps Windows line endings', () => {
		const crlf = TASK.replaceAll('\n', '\r\n');
		expect(getEntryText(crlf, 0)).toBe(getEntryText(TASK, 0));
		expect(set(crlf, 'One\nTwo')).toBe(set(TASK, 'One\nTwo').replaceAll('\n', '\r\n'));
		expect(set('* A\r\n* B\r\n', 'One\nTwo')).toBe('* A\r\nOne\r\nTwo\r\n* B\r\n');
	});

	it('shows indented text without its indentation, and keeps it', () => {
		const s = '* A\n  SCHEDULED: <2026-10-20 Tue>\n  One\n    - two\n   \n  Three\n* B\n';
		expect(getEntryText(s, 0)).toBe('One\n  - two\n \nThree');
		expect(set(s, 'One\n  - two\n \nThree\nFour')).toBe(s.replace('Three', 'Three\n  Four'));
		expect(set('* A\n  SCHEDULED: <2026-10-20 Tue>\n* B\n', 'New')).toBe(
			'* A\n  SCHEDULED: <2026-10-20 Tue>\n  New\n* B\n',
		);
	});

	it('never lets a line typed become a heading', () => {
		expect(set('* A\n* B\n', '* one\n** two\n*bold*')).toBe('* A\n * one\n ** two\n*bold*\n* B\n');
		const src = '#+begin_src org\n* in a block\n#+end_src';
		expect(set('* A\n* B\n', src)).toBe(`* A\n${src}\n* B\n`);
	});

	it('counts a checklist', () => {
		expect(checklistOf(getEntryText(TASK, 0)!)).toEqual({ done: 1, total: 2 });
		expect(checklistOf('1. [-] some\n + [x] y\nNot [ ] this')).toEqual({ done: 1, total: 2 });
		expect(checklistOf('- plain')).toBeNull();
	});
});
