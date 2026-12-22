import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabLink, type TabMessage } from './tabs';

afterEach(() => vi.useRealTimers());

describe('tabs on one vault', () => {
	it('hands a vault over once the other tab has saved', async () => {
		const got: TabMessage[] = [];
		let saved = false;
		const old = new TabLink((m) => {
			got.push(m);
			setTimeout(() => {
				saved = true;
				old.released(m.vault);
			}, 30);
		});
		const next = new TabLink(() => {});
		expect(await next.claim('v')).toBe(true);
		expect(saved).toBe(true);
		expect(got).toEqual([{ type: 'claim', vault: 'v', tab: next.id }]);
	});

	it('goes ahead when no other tab answers', async () => {
		vi.useFakeTimers();
		const alone = new TabLink(() => {});
		const claims = [alone.claim('v'), alone.claim('v')];
		await vi.advanceTimersByTimeAsync(1500);
		expect(await Promise.all(claims)).toEqual([false, false]);
	});
});
