import { describe, expect, it } from 'vitest';
import { linkAt } from './link-at';

/** `|` marks the cursor. */
const at = (marked: string) => linkAt(marked.replace('¦', ''), marked.indexOf('¦'));

describe('the link at the cursor', () => {
	it('finds bracket links and bare addresses, and nothing beside them', () => {
		expect(at('see [[id:a1][My ¦note]] now')).toEqual({ target: 'id:a1', text: 'My note' });
		expect(at('¦[[https://x.org]]')).toEqual({ target: 'https://x.org', text: null });
		expect(at('at https://x.org/a¦?b=1, then')).toEqual({
			target: 'https://x.org/a?b=1',
			text: null,
		});
		expect(at('see¦ [[id:a1][My note]]')).toBeNull();
		expect(at('plain ¦text')).toBeNull();
	});

	it('leaves out links the app has nothing to open for', () => {
		expect(at('[[file:pic¦.png]]')).toBeNull();
	});
});
