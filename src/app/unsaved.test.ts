import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetNoted, notedEdits, putBack, Unsaved } from './unsaved';

beforeEach(() => {
	const store = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k),
	});
});

describe('edits not saved when the page closed', () => {
	it('are noted until they are saved', () => {
		const unsaved = new Unsaved();
		const saved = unsaved.add('a.org', 'one', 'two');
		unsaved.note('v');
		expect(notedEdits('v')).toEqual([{ path: 'a.org', text: 'two', from: ['one'], inVault: true }]);
		expect(notedEdits('other')).toEqual([]);
		saved();
		expect(unsaved.size).toBe(0);
		// Nothing to note leaves what another tab noted alone.
		unsaved.note('v');
		expect(notedEdits('v')).toHaveLength(1);
		forgetNoted('v');
		expect(notedEdits('v')).toEqual([]);
	});

	it('are put back whichever version had been saved', () => {
		const unsaved = new Unsaved();
		const first = unsaved.add('a.org', 'one', 'two');
		unsaved.add('a.org', 'two', 'three');
		unsaved.note('v');
		const edit = notedEdits('v')[0]!;
		for (const now of ['one', 'two', null]) expect(putBack(edit, now)).toBe('three');
		expect(putBack(edit, 'three')).toBeNull();
		first();
		unsaved.note('v');
		expect(notedEdits('v')[0]!.from).toEqual(['two']);
	});

	it('are merged with a change made elsewhere since', () => {
		const edit = { path: 'a.org', text: 'a\nb!\nc\nd\n', from: ['a\nb\nc\nd\n'], inVault: true };
		expect(putBack(edit, 'a\nb\nc\nd\ne\n')).toBe('a\nb!\nc\nd\ne\n');
		// Saved after all, and changed again since: nothing to put back.
		expect(putBack(edit, 'a\nb!\nc\nd\ne\n')).toBeNull();
	});

	it('ignores a damaged note', () => {
		localStorage.setItem('mycelium:unsaved:v', '{oops');
		expect(notedEdits('v')).toEqual([]);
		localStorage.setItem('mycelium:unsaved:v', '[null, {"path": 1}]');
		expect(notedEdits('v')).toEqual([]);
	});
});
