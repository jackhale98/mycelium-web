import { describe, expect, it } from 'vitest';
import { href, parseHash } from './routes';

describe('addresses', () => {
	it('opens an address with a bare % instead of failing', () => {
		expect(parseHash('#/search/100%')).toEqual({ name: 'search', q: '100%' });
		expect(parseHash('#/tags/50%%20off')).toEqual({ name: 'tags', tag: '50% off' });
		expect(parseHash('#/search/%E0%A4')).toEqual({ name: 'search', q: '%E0%A4' });
	});

	it('reads back every address it writes', () => {
		for (const q of ['100%', 'a/b?c#d', 'née 日本', '%41'])
			expect(parseHash(href.search(q))).toEqual({ name: 'search', q });
		expect(parseHash(href.file('dir/50% #1.org', '*A & B'))).toEqual({
			name: 'file',
			path: 'dir/50% #1.org',
			at: '*A & B',
		});
	});
});
