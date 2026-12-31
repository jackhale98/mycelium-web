import { foldEffect, foldedRanges } from '@codemirror/language';
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { folding } from './fold-commands';
import { describe, expect, it } from 'vitest';
import {
	continueList,
	indentItem,
	moveDown,
	moveUp,
	nextBullet,
	outdentItem,
	toggleItemCheckbox,
} from './list-commands';

/** Run a command on `text`, with `|` marking the cursor; returns the new text with `|`. */
function exec(cmd: StateCommand, text: string): string | false {
	const at = text.indexOf('|');
	let state = EditorState.create({
		doc: text.replace('|', ''),
		selection: EditorSelection.cursor(at),
	});
	const ok = cmd({ state, dispatch: (tr) => (state = tr.state) });
	if (!ok) return false;
	const doc = state.doc.toString();
	const head = state.selection.main.head;
	return doc.slice(0, head) + '|' + doc.slice(head);
}

describe('list editing', () => {
	it('continues bullets, numbers and checklists on Enter', () => {
		expect(exec(continueList, '- milk|')).toBe('- milk\n- |');
		expect(exec(continueList, '  + eggs|')).toBe('  + eggs\n  + |');
		expect(exec(continueList, '3. three|')).toBe('3. three\n4. |');
		expect(exec(continueList, '- [X] done|')).toBe('- [X] done\n- [ ] |');
		expect(exec(continueList, '- spl|it')).toBe('- spl\n- |it');
	});

	it('ends the list on an empty item, and ignores other lines', () => {
		expect(exec(continueList, '- one\n- |')).toBe('- one\n|');
		expect(exec(continueList, '  - [ ] |')).toBe('  |');
		expect(exec(continueList, 'plain text|')).toBe(false);
		expect(exec(continueList, '* Heading|')).toBe(false);
	});

	it('indents and outdents an item with its children', () => {
		expect(exec(indentItem, '- a\n- b|\n  - c\n- d')).toBe('- a\n  - b|\n    - c\n- d');
		expect(exec(outdentItem, '- a\n  - b|\n    - c')).toBe('- a\n- b|\n  - c');
		expect(exec(indentItem, '1. a\n2. b|')).toBe('1. a\n   2. b|');
	});

	it('demotes and promotes headings', () => {
		expect(exec(indentItem, '* Head|')).toBe('** Head|');
		expect(exec(outdentItem, '** Head|')).toBe('* Head|');
		expect(exec(outdentItem, '* Head|')).not.toBe(false);
		expect(exec(indentItem, 'text|')).toBe(false);
	});

	it('toggles checkboxes and updates cookies', () => {
		expect(exec(toggleItemCheckbox, '* Tasks [0/1]\n- [ ] one|')).toBe('* Tasks [1/1]\n- [X] one|');
	});

	it('steps bullets', () => {
		expect([nextBullet('-'), nextBullet('9)'), nextBullet('a.')]).toEqual(['-', '10)', 'b.']);
	});
});

describe('moving headings and items', () => {
	it('takes a heading with everything under it, and the cursor along', () => {
		expect(exec(moveDown, '* On|e\ntext\n** Sub\n* Two\nmore\n')).toBe(
			'* Two\nmore\n* On|e\ntext\n** Sub\n',
		);
		expect(exec(moveUp, '* One\n* Two|\nmore')).toBe('* Two|\nmore\n* One\n');
	});
	it('stays put at the end of its row, rather than leave its text behind', () => {
		expect(exec(moveUp, '* On|e\ntext\n* Two\n')).toBe('* On|e\ntext\n* Two\n');
		expect(exec(moveDown, '* One\n** S|ub\ntext\n* Two\n')).toBe('* One\n** S|ub\ntext\n* Two\n');
		expect(exec(moveDown, '1. a\n2. b|\n')).toBe('1. a\n2. b|\n');
	});
	it('moves a list item, its number staying in order', () => {
		expect(exec(moveDown, '9. ni|ne\n   more\n10. ten\n')).toBe('9. ten\n10. ni|ne\n    more\n');
		expect(exec(moveUp, '9. nine\n|10. ten\n')).toBe('|9. ten\n10. nine\n');
		expect(exec(moveUp, '- a\n- [ ] b|\n')).toBe('- [ ] b|\n- a\n');
	});
	it('leaves a line of text to the editor’s own line moving', () => {
		expect(exec(moveUp, '* One\nte|xt\n')).toBe(false);
	});
	it('keeps what’s folded folded', () => {
		const text = '* One\nhidden\n* Two\nshown\n';
		let state = EditorState.create({ doc: text, extensions: folding });
		state = state.update({ effects: foldEffect.of({ from: 5, to: 12 }) }).state;
		moveDown({ state, dispatch: (tr) => (state = tr.state) });
		const folds: string[] = [];
		foldedRanges(state).between(0, state.doc.length, (a, b) => {
			folds.push(state.sliceDoc(a, b));
		});
		expect(state.doc.toString()).toBe('* Two\nshown\n* One\nhidden\n');
		expect(folds).toEqual(['\nhidden']);
	});
});
