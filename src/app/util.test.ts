import { describe, expect, it } from 'vitest';
import { isoWeek, repeatWords, slugify } from './util';

describe('slugify (org-roam-node-slugify)', () => {
	it.each([
		['Hello, World!', 'hello_world'],
		['  Leading and trailing  ', 'leading_and_trailing'],
		['Café crème', 'cafe_creme'],
		['Œuvre — naïve résumé', 'œuvre_naive_resume'],
		// U+0328 (ogonek) is not in org-roam's list, so ą survives.
		['Gdańsk w Polsce: ąę', 'gdansk_w_polsce_ąę'],
		['数学 ノート', '数学_ノート'],
		['C++ / Rust (2026)', 'c_rust_2026'],
	])('%s → %s', (title, slug) => {
		expect(slugify(title)).toBe(slug);
	});
});

describe('isoWeek (the week number of org’s agenda)', () => {
	it.each([
		['2026-12-31', 53],
		['2027-01-03', 53], // Sunday: still last year's week
		['2027-01-04', 1],
		['2024-12-30', 1], // Monday: already next year's
		['2026-06-15', 25],
	])('%s is in week %i', (day, week) => {
		expect(isoWeek(day)).toBe(week);
	});
});

describe('repeatWords', () => {
	it.each([
		['+1w', 'weekly'],
		['++2m', 'every 2 months'],
		['.+2d/4d', 'every 2 days'],
		['+1y', 'yearly'],
		['nonsense', 'nonsense'],
	])('%s → %s', (cookie, words) => {
		expect(repeatWords(cookie)).toBe(words);
	});
});
