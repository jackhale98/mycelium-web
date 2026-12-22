import { describe, expect, it, vi } from 'vitest';
import { keepBoth, keepDraft, saveDrafts } from './drafts';

describe('drafts', () => {
	it('saves open editors until they close', () => {
		const save = vi.fn();
		const forget = keepDraft(save);
		saveDrafts();
		forget();
		saveDrafts();
		expect(save).toHaveBeenCalledTimes(1);
	});

	it('keeps a change that arrived while typing', () => {
		const base = '* A\none\n* B\ntwo\n';
		expect(keepBoth(base, '* A\none!\n* B\ntwo\n', '* A\none\n* B\ntwo\n* C\n')).toBe(
			'* A\none!\n* B\ntwo\n* C\n',
		);
	});

	it('keeps both versions of a line changed on both sides', () => {
		expect(keepBoth('a\nb\n', 'a\nmine\n', 'a\ntheirs\n')).toBe('a\nmine\ntheirs\n');
		expect(keepBoth('a\nb', 'a\nmine', 'a\ntheirs')).toBe('a\nmine\ntheirs');
	});
});
