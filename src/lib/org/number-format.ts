/// Numbers as Emacs reads and writes them: `string-to-number`,
/// `number-to-string`, and `format` with one number. Doubles are rounded
/// exactly, halves to even, as C's printf does (JavaScript's `toFixed`
/// rounds halves up).

export interface EmacsNumber {
	n: number;
	/** Whole numbers, exactly. */
	int: bigint | null;
}

/** `string-to-number`: the number text starts with, else 0. */
export function toNumber(text: string): EmacsNumber {
	const m = /^[ \t]*([-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)/.exec(text);
	if (!m) return { n: 0, int: 0n };
	const whole = /^([-+]?)(\d+)\.?$/.exec(m[1]!);
	if (whole) {
		const v = BigInt(whole[2]!) * (whole[1] === '-' ? -1n : 1n);
		return { n: Number(v), int: v };
	}
	return { n: Number(m[1]), int: null };
}

const pow10 = (n: number) => 10n ** BigInt(n);

/** A finite, positive double as an exact fraction. */
function fraction(x: number): [bigint, bigint] {
	const bits = new DataView(new ArrayBuffer(8));
	bits.setFloat64(0, x);
	const raw = bits.getBigUint64(0);
	const exponent = Number((raw >> 52n) & 0x7ffn);
	const mantissa = (raw & 0xfffffffffffffn) | (exponent ? 1n << 52n : 0n);
	const shift = (exponent || 1) - 1075;
	return shift >= 0 ? [mantissa << BigInt(shift), 1n] : [mantissa, 1n << BigInt(-shift)];
}
/** `x × 10^places` as a whole number, halves to even. */
function scaled(x: number, places: number): bigint {
	let [a, b] = fraction(x);
	if (places >= 0) a *= pow10(places);
	else b *= pow10(-places);
	const q = a / b;
	const twice = (a % b) * 2n;
	return twice > b || (twice === b && q % 2n === 1n) ? q + 1n : q;
}
const point = (digits: string, places: number) => {
	const d = digits.padStart(places + 1, '0');
	return places ? `${d.slice(0, -places)}.${d.slice(-places)}` : d;
};
const minus = (x: number) => (x < 0 || Object.is(x, -0) ? '-' : '');
const endless = (x: number) => (Number.isNaN(x) ? 'nan' : `${minus(x)}inf`);

/** C's `%.<p>f` */
export function fixed(x: number, p: number): string {
	if (!Number.isFinite(x)) return endless(x);
	return minus(x) + point(scaled(Math.abs(x), p).toString(), p);
}
/** The digits and power of ten of `%.<p>e` */
function science(x: number, p: number): [string, number] {
	if (x === 0) return ['0'.repeat(p + 1), 0];
	const a = Math.abs(x);
	let e = Number(a.toExponential().split('e')[1]);
	let digits = scaled(a, p - e).toString();
	if (digits.length > p + 1) {
		e += 1;
		digits = digits.slice(0, p + 1);
	}
	return [digits, e];
}
const power = (e: number) => `e${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
/** C's `%.<p>e` */
export function exponential(x: number, p: number): string {
	if (!Number.isFinite(x)) return endless(x);
	const [digits, e] = science(x, p);
	return minus(x) + point(digits, p) + power(e);
}
/** C's `%.<p>g`; `keep` (`#`) keeps trailing zeros. */
export function general(x: number, p: number, keep = false): string {
	if (!Number.isFinite(x)) return endless(x);
	const size = Math.max(1, p);
	const [digits, e] = science(x, size - 1);
	const trim = (s: string) => (keep || !s.includes('.') ? s : s.replace(/\.?0+$/, ''));
	return e >= -4 && e < size
		? trim(fixed(x, size - 1 - e))
		: minus(x) + trim(point(digits, size - 1)) + power(e);
}

/** `number-to-string` */
export function numberToString({ n, int }: EmacsNumber): string {
	if (int !== null) return int.toString();
	if (!Number.isFinite(n)) return `${n < 0 ? '-' : ''}1.0e+INF`;
	let s = '';
	for (let p = 1; p <= 17; p += 1) {
		s = general(n, p);
		if (Number(s) === n) break;
	}
	// The shortest digits that read back the same, but in full below 1e15 or so.
	if (/e\+/.test(s) && Math.abs(n) < 1e21) {
		const [, e = '0'] = s.split('e');
		const size = s.split('e')[0]!.replace(/[-.]/g, '').length;
		if (Number(e) < Math.max(size, 15)) s = general(n, Number(e) + 1);
	}
	return /[.e]/.test(s) ? s : `${s}.0`;
}

/**
 * `(format fmt number)`: null if `fmt` isn't a format for one number.
 * (Without a `%` it's just that text, as in Emacs.)
 */
export function formatNumber(fmt: string, number: EmacsNumber): string | null {
	const { n, int } = number;
	let used = false;
	let bad = false;
	const out = fmt.replace(
		/%(?:%|([-+ #0]*)(\d*)(?:\.(\d*))?([a-zA-Z])|)/g,
		(all, flags = '', width = '', precision: string | undefined, kind?: string) => {
			if (all === '%%') return '%';
			if (!kind || used || !'dfgesSxXoc'.includes(kind)) {
				bad = true;
				return all;
			}
			used = true;
			const p = precision === undefined ? null : Math.min(100, Number(precision || 0));
			const text = 'sSc'.includes(kind);
			let s: string;
			if (kind === 's' || kind === 'S') {
				s = numberToString(number);
				if (p !== null) s = s.slice(0, p);
			} else if (kind === 'c') s = String.fromCodePoint(Math.max(0, Math.min(0x10ffff, n | 0)));
			else if (!Number.isFinite(n) && int === null) s = endless(n);
			else if ('dxXo'.includes(kind)) {
				const v = int ?? BigInt(Math.trunc(n));
				const digits = (v < 0n ? -v : v).toString(kind === 'd' ? 10 : kind === 'o' ? 8 : 16);
				s =
					(v < 0n ? '-' : '') +
					(kind === 'X' ? digits.toUpperCase() : digits).padStart(p ?? 0, '0');
			} else if (kind === 'f') s = fixed(n, p ?? 6);
			else if (kind === 'e') s = exponential(n, p ?? 6);
			else s = general(n, p ?? 6, flags.includes('#'));
			if (!s.startsWith('-') && !text)
				s = `${flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : ''}${s}`;
			const w = Math.min(1000, Number(width || 0));
			if (flags.includes('-')) return s.padEnd(w);
			if (flags.includes('0') && !text) {
				const sign = /^[-+ ]?/.exec(s)![0];
				return sign + s.slice(sign.length).padStart(w - sign.length, '0');
			}
			return s.padStart(w);
		},
	);
	return bad ? null : out;
}
