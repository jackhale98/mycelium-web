import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { calc } from '../calc';
import {
	exponential,
	fixed,
	formatNumber,
	general,
	numberToString,
	toNumber,
} from '../number-format';
import { askEmacs, hasEmacs, random } from './emacs';

const PROBES = readFileSync(
	new URL('../../../../tests/fixtures/emacs-tables/calc.txt', import.meta.url),
	'utf8',
)
	.trimEnd()
	.split('\n')
	.map((line) => {
		const at = line.lastIndexOf(' => ');
		return [line.slice(0, at), line.slice(at + 4)] as const;
	});

const said = (text: string) => {
	const r = calc(text);
	return 'text' in r ? r.text : 'error' in r ? '#ERROR' : null;
};
const ASK = `(lambda (s) (condition-case nil
  (let ((r (calc-eval (cons s org-calc-default-modes)))) (if (stringp r) r "#ERROR"))
  (error "#ERROR")))`;

describe('sums, as Calc does them', () => {
	it('gives what Emacs gives', () => {
		const wrong = PROBES.filter(([text, want]) => said(text) !== want);
		expect(wrong.map(([text, want]) => `${text}: ${said(text)}, not ${want}`)).toEqual([]);
	});
	it('says so when it can’t, rather than guess', () => {
		for (const text of ['1+x', 'sqrt(-4)', '1:3', '16#ff', 'foo(3)', '(Buy milk, eggs)', '1,000']) {
			expect(calc(text), text).toHaveProperty('unsupported');
		}
	});
	it('isn’t held up by huge powers and factorials', () => {
		const start = performance.now();
		for (const text of ['9^9^9', '99999999!', '2^(10^12)', '10^10^10^10']) calc(text);
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

describe.skipIf(!hasEmacs)('sums, next to Emacs', () => {
	it('the recorded answers are still its answers', () => {
		expect(
			askEmacs(
				PROBES.map((p) => p[0]),
				'',
				ASK,
			),
		).toEqual(PROBES.map((p) => p[1]));
	}, 60_000);
	it('agrees on random sums', () => {
		const r = random(11);
		const number = () => {
			const n = [r(20), r(2000), r(100000) / 100, r(1000) / 1000][r(4)]!;
			return r(6) ? `(${n})` : `(-${n})`;
		};
		const sum = (deep: number): string => {
			if (deep > 2 || !r(4)) return number();
			if (!r(6)) return `${['abs', 'round', 'floor', 'ceil'][r(4)]}(${sum(deep + 1)})`;
			if (!r(6))
				return `${['vsum', 'vmean', 'vmax', 'vmin'][r(4)]}([${[number(), number(), number()].join(', ')}])`;
			return `${sum(deep + 1)}${['+', '-', '*', '/', ' - ', '*'][r(6)]}${sum(deep + 1)}`;
		};
		const texts = Array.from({ length: 600 }, () => sum(0));
		const theirs = askEmacs(texts, '', ASK);
		const wrong = texts.flatMap((text, i) => {
			const ours = said(text);
			return ours === null || ours === theirs[i] ? [] : [`${text}: ${ours}, not ${theirs[i]}`];
		});
		expect(wrong).toEqual([]);
		expect(texts.filter((t) => said(t) !== null).length).toBeGreaterThan(550);
	}, 60_000);
});

describe('numbers as Emacs writes them', () => {
	it('reads the number at the start of a text', () => {
		expect(toNumber('12abc')).toEqual({ n: 12, int: 12n });
		expect(toNumber('-1.5e3 kg').n).toBe(-1500);
		expect(toNumber('text').n).toBe(0);
		expect(numberToString({ n: 3, int: null })).toBe('3.0');
		expect(numberToString({ n: 3, int: 3n })).toBe('3');
	});
	it('rounds exact halves to even, and others by their real value', () => {
		expect([0.5, 1.5, 2.5].map((n) => fixed(n, 0))).toEqual(['0', '2', '2']);
		expect(fixed(1.005, 2)).toBe('1.00');
		expect(fixed(0.125, 2)).toBe('0.12');
		expect(exponential(12345, 2)).toBe('1.23e+04');
		expect(general(1234567, 6)).toBe('1.23457e+06');
		expect(general(0.0001, 6)).toBe('0.0001');
	});
	it('fills a format, or refuses a bad one', () => {
		const f = (fmt: string, n: number) => formatNumber(fmt, toNumber(String(n)));
		expect(f('%.2f kg', 2.5)).toBe('2.50 kg');
		expect(f('%05.1f|', 3.14)).toBe('003.1|');
		expect(f('%-6.1f|', 3.14)).toBe('3.1   |');
		expect(f('%+d%%', 7)).toBe('+7%');
		expect(f('%.1f and %.1f', 1)).toBeNull();
		expect(f('%q', 1)).toBeNull();
	});
	it.skipIf(!hasEmacs)(
		'the same as `format`',
		() => {
			const formats = [
				'%.0f',
				'%.1f',
				'%.2f',
				'%.5f',
				'%d',
				'%g',
				'%e',
				'%.3g',
				'%s',
				'%8.2f|',
				'%-8.1f|',
				'%x',
			];
			const numbers = [
				'0',
				'0.5',
				'1.5',
				'2.675',
				'-2.5',
				'1e21',
				'123456789.125',
				'0.3333333333333333',
			];
			numbers.push('-7', '1e-7', '100', '255.5', '3.0');
			const cases = formats.flatMap((fmt) => numbers.map((n) => ({ fmt, n })));
			const theirs = askEmacs<{ fmt: string; n: string }, string | false>(
				cases,
				'',
				`(lambda (c) (condition-case nil
  (format (alist-get 'fmt c) (string-to-number (alist-get 'n c))) (error :json-false)))`,
			);
			const ours = cases.map(({ fmt, n }) => formatNumber(fmt, toNumber(n)) ?? false);
			expect(ours).toEqual(theirs);
		},
		60_000,
	);
});
