import { describe, expect, it } from 'vitest';
import { enterInList, toggleItem, type TextEdit } from './list-typing';

/** `|` marks the cursor. */
function run(marked: string, edit: (text: string, pos: number) => TextEdit | null) {
	const pos = marked.indexOf('|');
	const text = marked.replace('|', '');
	const e = edit(text, pos);
	if (!e) return null;
	const out = text.slice(0, e.from) + e.insert + text.slice(e.to);
	return `${out.slice(0, e.at)}|${out.slice(e.at)}`;
}

describe('lists in the notes field', () => {
	it('carries a list on at Enter, and leaves it from an empty item', () => {
		expect(run('- one|', enterInList)).toBe('- one\n- |');
		expect(run('a\n  - [X] one| two', enterInList)).toBe('a\n  - [X] one\n  - [ ] | two');
		expect(run('9. nine|', enterInList)).toBe('9. nine\n10. |');
		expect(run('- one\n- |', enterInList)).toBe('- one\n|');
		expect(run('plain|', enterInList)).toBeNull();
		expect(run('|- one', enterInList)).toBeNull();
	});

	it('turns a line into an item and back', () => {
		const box = (t: string, p: number) => toggleItem(t, p, true);
		const dot = (t: string, p: number) => toggleItem(t, p, false);
		expect(run('a\nmi|lk', box)).toBe('a\n- [ ] mi|lk');
		expect(run('- [ ] mi|lk', box)).toBe('mi|lk');
		expect(run('- mi|lk', box)).toBe('- [ ] mi|lk');
		expect(run('  2. [X] mi|lk', dot)).toBe('  2. mi|lk');
		expect(run('- mi|lk', dot)).toBe('mi|lk');
		expect(run('|', box)).toBe('- [ ] |');
	});
});
