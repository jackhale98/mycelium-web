import { expect, it } from 'vitest';
import { exclusive } from './lock';

it('runs tasks under one name one after another, and carries on after a failure', async () => {
	const log: string[] = [];
	const task =
		(name: string, ms: number, fail = false) =>
		async () => {
			log.push(`${name} starts`);
			await new Promise((r) => setTimeout(r, ms));
			log.push(`${name} ends`);
			if (fail) throw new Error(name);
			return name;
		};
	const first = exclusive('vault', task('a', 20, true));
	const second = exclusive('vault', task('b', 5));
	const other = exclusive('another', task('c', 1));
	await expect(first).rejects.toThrow('a');
	expect(await second).toBe('b');
	expect(await other).toBe('c');
	expect(log.filter((l) => !l.startsWith('c'))).toEqual([
		'a starts',
		'a ends',
		'b starts',
		'b ends',
	]);
	expect(log.indexOf('c ends')).toBeLessThan(log.indexOf('a ends'));
});
