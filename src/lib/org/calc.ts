/// The part of Emacs Calc that table formulas use: exact integers, decimal
/// floats of a chosen precision, vectors (ranges), dates, comparisons and the
/// common functions, read and written as Calc reads and writes them. A result
/// is what Emacs would put in the field, digit for digit. What Emacs can do
/// and this can't is reported as such, never guessed at.

export interface CalcModes {
	/** `calc-internal-prec`: significant digits worked with. */
	prec: number;
	/** `calc-float-format`: how floats are written. */
	format: ['float' | 'fix' | 'sci' | 'eng', number];
	angle: 'deg' | 'rad';
	/** The result has to be a number (or vector): org's `N`, `T`, `t` and `U`. */
	number: boolean;
	/** For `now()`. */
	now: () => Date;
}

/** `org-calc-default-modes` */
export const DEFAULT_MODES: CalcModes = {
	prec: 12,
	format: ['float', 8],
	angle: 'deg',
	number: false,
	now: () => new Date(),
};

export type CalcResult =
	| { text: string }
	/** Not something Calc can read or work out: org writes `#ERROR`. */
	| { error: string }
	/** Emacs would give an answer, but this doesn't know it. */
	| { unsupported: string };

class CalcError extends Error {}
class Unsupported extends Error {}
/** Emacs would leave it as a formula (`x + 1`): no number, when a number is wanted. */
class Symbolic extends Unsupported {}
const fail = (why: string): never => {
	throw new CalcError(why);
};
const cannot = (why: string): never => {
	throw new Unsupported(why);
};
const symbolic = (why: string): never => {
	throw new Symbolic(why);
};

// ---------------------------------------------------------------------------
// Values

interface Int {
	t: 'int';
	v: bigint;
}
/** `m × 10^e`, with no trailing zeros in `m` */
interface Float {
	t: 'float';
	m: bigint;
	e: number;
}
interface Vec {
	t: 'vec';
	v: Val[];
}
/** `string("…")`: words, as words. */
interface Str {
	t: 'str';
	v: string;
}
/** Days since the year 0, with a fraction where there's a time. */
interface OrgDate {
	t: 'date';
	v: Num;
}
/** Words, perhaps with a number before them: `hello world`, `5 kg`. */
interface Words {
	t: 'words';
	n: Num;
	v: string[];
}
interface Special {
	t: 'inf' | '-inf' | 'nan';
}
/** Something Calc leaves as it is: a division by zero. */
interface Left {
	t: 'left';
	v: string;
}
type Num = Int | Float;
type Val = Num | Vec | Str | OrgDate | Words | Special | Left;

const int = (v: bigint | number): Int => ({ t: 'int', v: BigInt(v) });
const ZERO = int(0);
const ONE = int(1);
const bool = (b: boolean) => (b ? ONE : ZERO);
const isNum = (v: Val): v is Num => v.t === 'int' || v.t === 'float';
const magnitude = (v: bigint) => (v < 0n ? -v : v);
const digits = (v: bigint) => (v === 0n ? 0 : magnitude(v).toString().length);
const pow10 = (n: number) => 10n ** BigInt(n);
const MAX_DIGITS = 2000;

/** Move the point `n` places, rounding halves away from zero (`math-scale-rounding`). */
function scaleRounding(v: bigint, n: number): bigint {
	if (n >= 0) return v * pow10(n);
	if (-n > digits(v) + 1) return 0n;
	const by = pow10(-n);
	const q = (magnitude(v) * 2n + by) / (by * 2n);
	return v < 0n ? -q : q;
}

const parts = (a: Num): { m: bigint; e: number } => (a.t === 'int' ? { m: a.v, e: 0 } : a);
/** The integer a value is, if it is one. */
const whole = (a: Val): bigint | null =>
	a.t === 'int' ? a.v : a.t === 'float' && a.e >= 0 ? a.m * pow10(a.e) : null;
const signOf = (a: Num) => {
	const { m } = parts(a);
	return m > 0n ? 1 : m < 0n ? -1 : 0;
};
const isZero = (a: Val) => isNum(a) && signOf(a) === 0;
const toDouble = (a: Num) => {
	const { m, e } = parts(a);
	return Number(`${m}e${e}`);
};

const WORDS_IN_SUMS = 'It has words where a number was expected';

// ---------------------------------------------------------------------------
// Working things out

class Calc {
	readonly modes: CalcModes;
	constructor(modes: CalcModes) {
		this.modes = modes;
	}

	get prec() {
		return this.modes.prec;
	}

	/** `math-make-float`: to the working precision, without trailing zeros. */
	float(m: bigint, e: number, prec = this.prec): Float {
		const over = digits(m) - prec;
		if (over > 0) {
			m = scaleRounding(m, -over);
			e += over;
		}
		if (m === 0n) return { t: 'float', m: 0n, e: 0 };
		while (m % 10n === 0n) {
			m /= 10n;
			e += 1;
		}
		return { t: 'float', m, e };
	}
	toFloat = (a: Num): Float => {
		const { m, e } = parts(a);
		return this.float(m, e);
	};
	/** From a function worked out in floating point. */
	fromDouble(d: number): Float {
		if (!Number.isFinite(d)) return cannot('The number is too large');
		if (d !== 0 && Math.abs(d) < 1e-300) return cannot('The number is too small');
		if (this.prec > 15) return cannot('Functions work with up to 15 digits');
		const [m = '0', e = '0'] = d.toExponential(this.prec - 1).split('e');
		const point = m.indexOf('.');
		return this.float(
			BigInt(m.replace('.', '')),
			Number(e) - (point === -1 ? 0 : m.length - point - 1),
		);
	}

	/** Worked out with two digits to spare, as Calc does for sums and the like. */
	carefully(f: (c: Calc) => Val): Val {
		const result = f(new Calc({ ...this.modes, prec: this.prec + 2 }));
		return result.t === 'float' ? this.toFloat(result) : result;
	}

	compare(a: Num, b: Num): number {
		const x = parts(a);
		const y = parts(b);
		// Without working out every zero of 1e400.
		const size = (p: { m: bigint; e: number }) => (p.m === 0n ? -Infinity : digits(p.m) + p.e);
		const sa = signOf(a);
		const sb = signOf(b);
		if (sa !== sb) return sa - sb;
		if (size(x) !== size(y)) return size(x) > size(y) ? sa : -sa;
		const e = Math.min(x.e, y.e);
		const d = x.m * pow10(x.e - e) - y.m * pow10(y.e - e);
		return d > 0n ? 1 : d < 0n ? -1 : 0;
	}

	addNum(a: Num, b: Num): Num {
		if (a.t === 'int' && b.t === 'int') return int(a.v + b.v);
		const x = this.toFloat(a);
		const y = this.toFloat(b);
		const [hi, lo] = x.e >= y.e ? [x, y] : [y, x];
		const diff = hi.e - lo.e;
		if (diff >= this.prec * 2) return hi.m === 0n ? lo : hi;
		return this.float(hi.m * pow10(diff) + lo.m, lo.e);
	}
	negNum = (a: Num): Num => (a.t === 'int' ? int(-a.v) : { ...a, m: -a.m });
	mulNum(a: Num, b: Num): Num {
		if (a.t === 'int' && b.t === 'int') return int(a.v * b.v);
		// (An exact zero stays exact.)
		if ((a.t === 'int' && a.v === 0n) || (b.t === 'int' && b.v === 0n))
			return a.t === 'int' && b.t === 'int' ? ZERO : { t: 'float', m: 0n, e: 0 };
		const x = this.toFloat(a);
		const y = this.toFloat(b);
		return this.float(x.m * y.m, x.e + y.e);
	}
	divNum(a: Num, b: Num): Num {
		if (a.t === 'int' && b.t === 'int' && a.v % b.v === 0n) return int(a.v / b.v);
		const x = this.toFloat(a);
		const y = this.toFloat(b);
		const scale = Math.max(this.prec + 1 - (digits(x.m) - digits(y.m)), 0);
		return this.float((x.m * pow10(scale)) / y.m, x.e - y.e - scale);
	}

	neg(a: Val): Val {
		if (isNum(a)) return this.negNum(a);
		if (a.t === 'vec') return { t: 'vec', v: a.v.map((x) => this.neg(x)) };
		if (a.t === 'inf') return { t: '-inf' };
		if (a.t === '-inf') return { t: 'inf' };
		if (a.t === 'nan') return a;
		if (a.t === 'words') return { ...a, n: this.negNum(a.n) };
		return this.odd(a);
	}
	/** A value that doesn't go in a sum. */
	odd(...values: Val[]): never {
		if (values.some((v) => v.t === 'left')) return symbolic('It divides by zero');
		if (values.some((v) => v.t === 'words')) return symbolic(WORDS_IN_SUMS);
		if (values.some((v) => v.t === 'str')) return cannot(WORDS_IN_SUMS);
		return cannot('It mixes ranges, dates and numbers in a way that isn’t supported');
	}
	/** Each to each, or one to all. */
	each(a: Val, b: Val, f: (x: Val, y: Val) => Val): Vec | null {
		if (a.t === 'vec' && b.t === 'vec') {
			if (a.v.length !== b.v.length) return this.odd(a, b);
			return { t: 'vec', v: a.v.map((x, i) => f(x, b.v[i]!)) };
		}
		if (a.t === 'vec') return { t: 'vec', v: a.v.map((x) => f(x, b)) };
		if (b.t === 'vec') return { t: 'vec', v: b.v.map((y) => f(a, y)) };
		return null;
	}
	add(a: Val, b: Val): Val {
		if (isNum(a) && isNum(b)) return this.addNum(a, b);
		if (a.t === 'nan' || b.t === 'nan') return { t: 'nan' };
		const both = this.each(a, b, (x, y) => this.add(x, y));
		if (both) return both;
		if (a.t === 'date' && isNum(b)) return { t: 'date', v: this.addNum(a.v, b) };
		if (isNum(a) && b.t === 'date') return { t: 'date', v: this.addNum(b.v, a) };
		if (a.t === 'words' && isZero(b)) return a;
		if (b.t === 'words' && isZero(a)) return b;
		if (a.t === 'words' && b.t === 'words' && a.v.join(' ') === b.v.join(' '))
			return this.words(this.addNum(a.n, b.n), a.v);
		if ((a.t === 'inf' || a.t === '-inf') && (isNum(b) || b.t === a.t)) return a;
		if ((b.t === 'inf' || b.t === '-inf') && isNum(a)) return b;
		return this.odd(a, b);
	}
	sub(a: Val, b: Val): Val {
		if (a.t === 'date' && b.t === 'date') return this.addNum(a.v, this.negNum(b.v));
		if (b.t === 'date') return this.odd(a, b);
		return this.add(a, this.neg(b));
	}
	words(n: Num, v: string[]): Val {
		if (isZero(n)) return n;
		return { t: 'words', n: this.compare(n, ONE) === 0 ? ONE : n, v };
	}
	mul(a: Val, b: Val): Val {
		if (isNum(a) && isNum(b)) return this.mulNum(a, b);
		if (a.t === 'nan' || b.t === 'nan') return { t: 'nan' };
		if (a.t === 'vec' && b.t === 'vec') {
			if (a.v.length !== b.v.length || !a.v.length) return this.odd(a, b);
			// Row by column: one number.
			return a.v.map((x, i) => this.mul(x, b.v[i]!)).reduce((x, y) => this.add(x, y));
		}
		const both = this.each(a, b, (x, y) => this.mul(x, y));
		if (both) return both;
		if (a.t === 'words' && isNum(b)) return this.words(this.mulNum(b, a.n), a.v);
		if (isNum(a) && b.t === 'words') return this.words(this.mulNum(a, b.n), b.v);
		if (a.t === 'words' && b.t === 'words' && !a.v.some((w) => b.v.includes(w)))
			return this.words(this.mulNum(a.n, b.n), [...a.v, ...b.v]);
		return this.odd(a, b);
	}
	div(a: Val, b: Val): Val {
		if (isNum(a) && isNum(b)) {
			if (!isZero(b)) return this.divNum(a, b);
			const spaced = a.t === 'int' && b.t === 'int' ? '/' : ' / ';
			return { t: 'left', v: `${this.write(a)}${spaced}${this.write(b)}` };
		}
		if (a.t === 'nan' || b.t === 'nan') return { t: 'nan' };
		if (a.t === 'vec' && isNum(b)) return { t: 'vec', v: a.v.map((x) => this.div(x, b)) };
		if (a.t === 'words' && isNum(b) && this.compare(b, ONE) === 0) return a;
		return this.odd(a, b);
	}
	/** Rounded down (`-1`), up (`1`), to the nearest (`0`) or towards zero (`null`), to an integer. */
	integer(a: Num, way: -1 | 0 | 1 | null): Int {
		const exact = whole(a);
		if (exact !== null) return int(exact);
		const { m, e } = parts(a);
		if (way === 0) return int(scaleRounding(m, e));
		const by = -e > digits(m) ? null : pow10(-e);
		const q = by === null ? 0n : m / by;
		if (way === -1 && m < 0n) return int(q - 1n);
		if (way === 1 && m > 0n) return int(q + 1n);
		return int(q);
	}
	rounded(a: Val, places: Val | undefined, way: -1 | 0 | 1 | null): Val {
		if (a.t === 'vec') return { t: 'vec', v: a.v.map((x) => this.rounded(x, places, way)) };
		if (a.t === 'date' && !places) return { t: 'date', v: this.integer(a.v, way) };
		if (a.t === 'nan') return a;
		if (!isNum(a)) return this.odd(a);
		const n = places ? whole(places) : 0n;
		if (n === null || magnitude(n) > 300n) return cannot('It rounds to a strange number of places');
		if (whole(a) !== null || n === 0n) return this.integer(a, way);
		const by = Number(n);
		const { m, e } = parts(a);
		const to = this.integer({ t: 'float', m, e: e + by }, way);
		if (by < 0) return int(to.v * pow10(-by));
		const result = this.float(to.v, -by);
		return result.e >= 0 ? int(whole(result)!) : result;
	}
	idiv(a: Val, b: Val): Val {
		if (!isNum(a) || !isNum(b) || isZero(b)) return this.odd(a, b);
		if (a.t === 'int' && b.t === 'int') {
			const q = a.v / b.v;
			return int(a.v % b.v !== 0n && a.v < 0n !== b.v < 0n ? q - 1n : q);
		}
		return this.integer(this.divNum(a, b), -1);
	}
	mod(a: Val, b: Val): Val {
		if (a.t === 'nan' || b.t === 'nan') return { t: 'nan' };
		if (!isNum(a) || !isNum(b) || isZero(b)) return this.odd(a, b);
		if (isZero(a)) return a;
		return this.sub(a, this.mul(b, this.idiv(a, b)));
	}

	pow(a: Val, b: Val): Val {
		if (a.t === 'nan' || b.t === 'nan') return { t: 'nan' };
		if (!isNum(a) || !isNum(b)) {
			if (a.t === 'words' || b.t === 'words') return symbolic(WORDS_IN_SUMS);
			return this.odd(a, b);
		}
		const n = whole(b);
		if (n !== null) {
			if (isZero(a) && n === 0n) return ONE;
			if (isZero(a) && n < 0n) return symbolic('It divides by zero');
			const times = Number(magnitude(n));
			if (a.t === 'int') {
				if (times * digits(a.v) > MAX_DIGITS) return cannot('The number is too large');
				const p = int(a.v ** magnitude(n));
				const result = n < 0n ? this.divNum(ONE, p) : p;
				return b.t === 'float' ? this.toFloat(result) : result;
			}
			if (times > 1e6) return cannot('The number is too large');
			if (times * Math.abs(digits(a.m) + a.e) > 1e5) return cannot('The number is too large');
			return this.carefully((c) => {
				let result: Num = c.toFloat(ONE);
				let square: Num = n < 0n ? c.divNum(ONE, a) : a;
				for (let k = times; k > 0; k = Math.floor(k / 2)) {
					if (k % 2) result = c.mulNum(result, square);
					if (k > 1) square = c.mulNum(square, square);
				}
				return result;
			});
		}
		if (signOf(a) < 0) return cannot('It takes a root of a negative number');
		if (isZero(a)) return this.toFloat(a);
		if (a.t === 'int' && a.v === 1n) return ONE;
		return this.fromDouble(toDouble(a) ** toDouble(b));
	}
	sqrt(a: Val): Val {
		if (a.t === 'nan') return a;
		if (!isNum(a)) return this.odd(a);
		if (signOf(a) < 0) return cannot('It takes a root of a negative number');
		if (a.t === 'int') {
			const r = isqrt(a.v);
			if (r * r === a.v) return int(r);
		}
		// Digits enough that what's cut off can't change the rounding.
		let { m, e } = parts(a);
		const more = Math.max(0, this.prec * 2 + 6 - digits(m));
		m *= pow10(more);
		e -= more;
		if (e % 2) {
			m *= 10n;
			e -= 1;
		}
		return this.float(isqrt(m), e / 2);
	}

	/** Less than zero, zero or more: null when Calc couldn't say either. */
	order(a: Val, b: Val): number | null {
		if (isNum(a) && isNum(b)) return this.compare(a, b);
		if (a.t === 'date' && b.t === 'date') return this.compare(a.v, b.v);
		const rank = (v: Val) => (v.t === 'inf' ? 1 : v.t === '-inf' ? -1 : isNum(v) ? 0 : null);
		const [x, y] = [rank(a), rank(b)];
		return x === null || y === null || x === y ? null : x - y;
	}
	equal(a: Val, b: Val): boolean | null {
		if (a.t === 'vec' && b.t === 'vec') {
			if (a.v.length !== b.v.length) return false;
			const each = a.v.map((x, i) => this.equal(x, b.v[i]!));
			return each.includes(false) ? false : each.includes(null) ? null : true;
		}
		if (a.t === 'str' && b.t === 'str') return a.v === b.v ? true : null;
		if (a.t === 'words' && b.t === 'words')
			return a.v.join(' ') === b.v.join(' ') && this.compare(a.n, b.n) === 0 ? true : null;
		const o = this.order(a, b);
		return o === null ? null : o === 0;
	}
	test(op: string, a: Val, b: Val): Val {
		const sure = (r: boolean | null): Val => {
			if (r !== null) return bool(r);
			if ([a, b].some((v) => v.t === 'words' || v.t === 'str'))
				return cannot('To compare words, put both sides in "quotes"');
			return this.odd(a, b);
		};
		if (op === '=') return sure(this.equal(a, b));
		if (op === '!=') {
			const same = this.equal(a, b);
			return sure(same === null ? null : !same);
		}
		const o = this.order(a, b);
		if (o === null) return sure(null);
		return bool(op === '<' ? o < 0 : op === '>' ? o > 0 : op === '<=' ? o <= 0 : o >= 0);
	}
	/** Null when it's neither true nor false. */
	truth(a: Val): boolean | null {
		if (isNum(a)) return !isZero(a);
		return null;
	}

	// ---- writing values

	write(a: Val): string {
		switch (a.t) {
			case 'int':
				return a.v.toString();
			case 'float':
				return this.writeFloat(a);
			case 'vec':
				if (a.v.some((x) => x.t === 'str')) return cannot('It gives several texts');
				return `[${a.v.map((x) => this.write(x)).join(', ')}]`;
			case 'str':
			case 'left':
				return a.v;
			case 'date':
				return this.writeDate(a.v);
			case 'words': {
				const words = a.v.join(' ');
				if (a.n.t === 'int' && a.n.v === 1n) return words;
				if (a.n.t === 'int' && a.n.v === -1n) return `-${words}`;
				return `${this.write(a.n)} ${words}`;
			}
			default:
				return a.t;
		}
	}
	/** `math-format-number` */
	writeFloat(a: Float): string {
		if (a.m < 0n) return `-${this.writeFloat({ ...a, m: -a.m })}`;
		const [style] = this.modes.format;
		let [, figs] = this.modes.format;
		let { m, e } = a;
		if (style === 'fix' && (figs < 0 || e + digits(m) > -figs)) {
			figs = Math.abs(figs);
			const s = scaleRounding(m, e + figs)
				.toString()
				.padStart(figs + 1, '0');
			return `${s.slice(0, s.length - figs)}.${figs ? s.slice(-figs) : ''}`;
		}
		if (figs < 0) figs += this.prec;
		if (figs > 0 && digits(m) > figs) {
			const over = digits(m) - figs;
			m = scaleRounding(m, -over);
			e += over;
		}
		let s = m.toString();
		const point = e + s.length;
		if (style === 'float' && point <= this.prec && point >= -1) {
			if (point === 0) return `0.${s}`;
			if (e > 0) return `${s}${'0'.repeat(e)}.`;
			if (point > 0) return `${s.slice(0, point)}.${s.slice(point)}`;
			return `0.${'0'.repeat(-point)}${s}`;
		}
		const lead = style === 'eng' ? 1 + ((point + 300002) % 3) : 1;
		s = s.padEnd(lead, '0');
		if (s.length > lead) s = `${s.slice(0, lead)}.${s.slice(lead)}`;
		return `${s}e${point - lead}`;
	}
	writeDate(v: Num): string {
		const day = this.integer(v, -1);
		const at = fromDays(Number(day.v));
		let time = '';
		if (v.t === 'float') {
			const seconds = this.integer(this.mulNum(this.addNum(v, this.negNum(day)), int(86400)), 0);
			const minutes = Math.floor(Number(seconds.v) / 60);
			if (minutes >= 1440) return this.writeDate({ t: 'float', m: day.v + 1n, e: 0 });
			time = ` ${two(Math.floor(minutes / 60))}:${two(minutes % 60)}`;
		}
		return `<${String(at.year).padStart(4, '0')}-${two(at.month)}-${two(at.day)} ${WEEKDAYS[at.weekday]}${time}>`;
	}
	date(text: string): OrgDate {
		const m = DATE_RE.exec(text);
		if (!m) return cannot('It has a date written in a way that isn’t supported');
		const day = int(toDays(Number(m[1]), Number(m[2]), Number(m[3])));
		if (m[4] === undefined) return { t: 'date', v: day };
		const seconds = Number(m[4]) * 3600 + Number(m[5]) * 60;
		const time = this.toFloat(this.divNum(int(seconds), int(86400)));
		return { t: 'date', v: this.addNum(day, time) };
	}
}

function isqrt(n: bigint): bigint {
	if (n < 2n) return n;
	let x = 10n ** BigInt(Math.ceil(digits(n) / 2));
	for (;;) {
		const next = (x + n / x) / 2n;
		if (next >= x) return x;
		x = next;
	}
}

const DATE_RE = /^<(\d{4})-(\d\d)-(\d\d)(?: +[^\s\d>+-]+)?(?: +(\d{1,2}):(\d\d))?>/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const two = (n: number) => String(n).padStart(2, '0');
/** Calc counts days from the first of January of the year 1, which is day 1. */
const EPOCH = 719163;
const toDays = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000 + EPOCH;
function fromDays(n: number) {
	const d = new Date((n - EPOCH) * 86400000);
	const year = d.getUTCFullYear();
	const month = d.getUTCMonth() + 1;
	return {
		year,
		month,
		day: d.getUTCDate(),
		weekday: d.getUTCDay(),
		yearday: n - toDays(year, 1, 1) + 1,
	};
}

// ---------------------------------------------------------------------------
// Functions

type Fn = (c: Calc, args: Val[]) => Val;

/** Everything in ranges and beside them, in one row. */
const inside = (v: Val[]): Val[] => v.flatMap((a) => (a.t === 'vec' ? inside(a.v) : [a]));
/** The numbers in a function's ranges. */
const flat = (args: Val[]): Val[] =>
	args.some((a) => a.t === 'words') ? symbolic(WORDS_IN_SUMS) : inside(args);
const vector = (a: Val | undefined): Val[] =>
	a?.t === 'vec' ? a.v : cannot('It needs a range there');

/** A function of one number. */
const real =
	(f: (c: Calc, a: Num) => Val): Fn =>
	(c, args) => {
		const [a] = args;
		if (!a || args.length > 1) return fail('Wrong number of arguments');
		return a.t === 'nan' ? a : isNum(a) ? f(c, a) : c.odd(a);
	};
const smooth = (f: (x: number) => number, ok: (x: number) => boolean = () => true) =>
	real((c, a) => {
		const x = toDouble(a);
		return ok(x) ? c.fromDouble(f(x)) : cannot('It’s outside what the function takes');
	});
const RAD = Math.PI / 180;
/** Angles come in degrees (or, with `R`, radians); right angles come out exact. */
const trig = (f: (x: number) => number, exact: Record<number, number>) =>
	real((c, a) => {
		const x = toDouble(a);
		if (Math.abs(x) > 36000) return cannot('The angle is too large');
		if (c.modes.angle === 'rad')
			return isZero(a) && exact[0] !== undefined ? int(exact[0]) : c.fromDouble(f(x));
		const turn = ((x % 360) + 360) % 360;
		const known = exact[turn];
		if (known !== undefined) return a.t === 'int' ? int(known) : c.toFloat(int(known));
		if (turn % 90 === 0) return cannot('It’s outside what the function takes');
		return c.fromDouble(f(turn * RAD));
	});
const arc = (f: (x: number) => number, ok: (x: number) => boolean = () => true) =>
	real((c, a) => {
		const x = toDouble(a);
		if (!ok(x)) return cannot('It’s outside what the function takes');
		if (c.modes.angle === 'rad') return isZero(a) && f(0) === 0 ? a : c.fromDouble(f(x));
		const angle = c.fromDouble(f(x) / RAD);
		const exact = a.t === 'int' && Math.abs(x) <= 1 ? whole(angle) : null;
		return exact === null ? angle : int(exact);
	});

/** `ln`, `log10`, `log`: a whole power of a whole base comes out exact. */
function log(c: Calc, a: Val | undefined, base: Val | null): Val {
	if (!a) return fail('Wrong number of arguments');
	if (a.t === 'nan') return a;
	if (!isNum(a) || (base && !isNum(base))) return c.odd(a);
	if (signOf(a) <= 0) return cannot('It takes the logarithm of zero or less');
	if (base && (signOf(base as Num) <= 0 || c.compare(base as Num, ONE) === 0))
		return cannot('It’s outside what the function takes');
	if (c.compare(a, ONE) === 0) return a.t === 'int' ? ZERO : c.toFloat(ZERO);
	if (!base) return c.fromDouble(Math.log(toDouble(a)));
	const b = base as Num;
	const guess = Math.round(Math.log(toDouble(a)) / Math.log(toDouble(b)));
	if (Number.isFinite(guess) && Math.abs(guess) < 1000) {
		const back = c.pow(b, int(guess));
		if (isNum(back) && c.compare(back, a) === 0)
			return a.t === 'int' && b.t === 'int' && guess >= 0 ? int(guess) : c.toFloat(int(guess));
	}
	const x = toDouble(a);
	const y = toDouble(b);
	return c.fromDouble(
		y === 10 ? Math.log10(x) : y === 2 ? Math.log2(x) : Math.log(x) / Math.log(y),
	);
}

const sum = (c: Calc, v: Val[]): Val => v.reduce((x, y) => c.add(x, y), ZERO);
function extreme(c: Calc, v: Val[], way: 1 | -1): Val {
	let best = v[0]!;
	if (v.some((x) => x.t === 'nan')) return { t: 'nan' };
	for (const x of v.slice(1)) {
		const o = c.order(x, best);
		if (o === null) return c.odd(x, best);
		if (o * way > 0) best = x;
	}
	return best;
}
function largest(c: Calc, args: Val[], way: 1 | -1): Val {
	if (args.some((a) => a.t === 'vec')) return cannot('For a range, use vmax or vmin');
	return args.length ? extreme(c, args, way) : { t: way === 1 ? '-inf' : 'inf' };
}
function sorted(c: Calc, v: Val[]): Val[] {
	return [...v].sort((a, b) => c.order(a, b) ?? c.odd(a, b));
}
/** `vvar`, `vsdev` and for a whole population `vpvar`, `vpsdev`. */
const variance =
	(whole: boolean, root: boolean): Fn =>
	(c, args) => {
		const v = flat(args);
		const n = v.length - (whole ? 0 : 1);
		if (n < 1) return symbolic('It needs at least two numbers');
		if (v.some((x) => x.t === 'nan')) return { t: 'nan' };
		const result = c.carefully((c) => {
			const mean = c.div(sum(c, v), int(v.length));
			const squares = v.map((x) => {
				const d = c.sub(x, mean);
				return c.mul(d, d);
			});
			return c.div(sum(c, squares), int(n));
		});
		return root ? c.sqrt(result) : result;
	};
const rounding =
	(way: -1 | 0 | 1 | null): Fn =>
	(c, [a, places]) =>
		a ? c.rounded(a, places, way) : fail('Wrong number of arguments');
const comparing =
	(op: string): Fn =>
	(c, args) =>
		args.length === 2 ? c.test(op, args[0]!, args[1]!) : fail('Wrong number of arguments');
const binary =
	(f: (c: Calc, a: Val, b: Val) => Val): Fn =>
	(c, args) =>
		args.length === 2 ? f(c, args[0]!, args[1]!) : fail('Wrong number of arguments');
const ofDate = (f: (at: ReturnType<typeof fromDays>, time: number) => number): Fn => {
	return (c, [a, ...more]) => {
		if (!a || more.length) return cannot('It’s used in a way that isn’t supported');
		if (a.t !== 'date') return cannot('It needs a date there');
		const day = c.integer(a.v, -1);
		const time = toDouble(c.addNum(a.v, c.negNum(day)));
		return int(f(fromDays(Number(day.v)), Math.round(time * 86400)));
	};
};
function gcd(a: bigint, b: bigint): bigint {
	[a, b] = [magnitude(a), magnitude(b)];
	while (b) [a, b] = [b, a % b];
	return a;
}
const integers = (args: Val[]) =>
	args.map((a) => (a.t === 'int' ? a.v : cannot('It needs whole numbers there')));

const FUNCTIONS: Record<string, Fn> = {
	vsum: (c, args) => c.carefully((c) => sum(c, flat(args))),
	vprod: (c, args) => c.carefully((c) => flat(args).reduce((x, y) => c.mul(x, y), ONE)),
	vcount: (_, args) => int(flat(args).length),
	vlen: (_, [a]) => int(a?.t === 'vec' ? a.v.length : 0),
	vmean: (c, args) => {
		const v = flat(args);
		if (!v.length) return symbolic('It needs some numbers');
		return c.carefully((c) => c.div(sum(c, v), int(v.length)));
	},
	vmax: (c, args) => (flat(args).length ? extreme(c, flat(args), 1) : { t: '-inf' }),
	vmin: (c, args) => (flat(args).length ? extreme(c, flat(args), -1) : { t: 'inf' }),
	vmedian: (c, args) => {
		const v = flat(args);
		if (!v.length) return symbolic('It needs some numbers');
		if (v.some((x) => x.t === 'words')) return symbolic(WORDS_IN_SUMS);
		if (v.some((x) => x.t === 'nan')) return { t: 'nan' };
		const s = sorted(c, v);
		const mid = s.length >> 1;
		return s.length % 2 ? s[mid]! : c.div(c.add(s[mid - 1]!, s[mid]!), int(2));
	},
	vhmean: (c, args) => {
		const v = flat(args);
		if (!v.length || v.some(isZero)) return cannot('It needs numbers above zero');
		return c.carefully((c) => {
			const over = v.map((x) => c.div(ONE, x));
			return c.div(int(v.length), sum(c, over));
		});
	},
	vgmean: (c, args) => {
		const v = flat(args);
		const product = v.reduce((x, y) => c.mul(x, y), ONE);
		if (!v.length || !isNum(product) || signOf(product) <= 0)
			return cannot('It needs numbers above zero');
		const root = c.fromDouble(toDouble(product) ** (1 / v.length));
		const exact = product.t === 'int' ? whole(root) : null;
		return exact !== null && exact ** BigInt(v.length) === whole(product) ? int(exact) : root;
	},
	vvar: variance(false, false),
	vsdev: variance(false, true),
	vpvar: variance(true, false),
	vpsdev: variance(true, true),
	max: (c, args) => largest(c, args, 1),
	min: (c, args) => largest(c, args, -1),
	abs: (c, [a]) => {
		if (!a) return fail('Wrong number of arguments');
		if (isNum(a)) return signOf(a) < 0 ? c.negNum(a) : a;
		if (a.t === 'nan') return a;
		if (a.t !== 'vec') return c.odd(a);
		return c.sqrt(
			sum(
				c,
				a.v.map((x) => c.mul(x, x)),
			),
		);
	},
	sign: real((_, a) => int(signOf(a))),
	round: rounding(0),
	floor: rounding(-1),
	ceil: rounding(1),
	trunc: rounding(null),
	float: real((c, a) => c.toFloat(a)),
	idiv: binary((c, a, b) => c.idiv(a, b)),
	mod: binary((c, a, b) => c.mod(a, b)),
	percent: (c, [a]) => (a ? c.div(a, int(100)) : fail('Wrong number of arguments')),
	incr: real((c, a) => (a.t === 'int' ? int(a.v + 1n) : c.odd({ t: 'vec', v: [] }))),
	decr: real((c, a) => (a.t === 'int' ? int(a.v - 1n) : c.odd({ t: 'vec', v: [] }))),
	sqr: (c, [a]) => (a ? c.pow(a, int(2)) : fail('Wrong number of arguments')),
	sqrt: real((c, a) => c.sqrt(a)),
	hypot: binary((c, a, b) => c.sqrt(c.add(c.mul(a, a), c.mul(b, b)))),
	fact: real((_, a) => {
		if (a.t !== 'int' || a.v < 0n || a.v > 800n) return cannot('It takes a strange factorial');
		let r = 1n;
		for (let i = 2n; i <= a.v; i += 1n) r *= i;
		return int(r);
	}),
	gcd: (_, args) => int(integers(args).reduce(gcd, 0n)),
	lcm: binary((_, a, b) => {
		const [x, y] = integers([a, b]) as [bigint, bigint];
		return x && y ? int(magnitude(x * y) / gcd(x, y)) : ZERO;
	}),
	exp: real((c, a) =>
		isZero(a) ? (a.t === 'int' ? ONE : c.toFloat(ONE)) : c.fromDouble(Math.exp(toDouble(a))),
	),
	ln: (c, [a]) => log(c, a, null),
	log10: (c, [a]) => log(c, a, int(10)),
	log: (c, [a, b]) => log(c, a, b ?? null),
	sin: trig(Math.sin, { 0: 0, 90: 1, 180: 0, 270: -1 }),
	cos: trig(Math.cos, { 0: 1, 90: 0, 180: -1, 270: 0 }),
	tan: trig(Math.tan, { 0: 0, 180: 0 }),
	arcsin: arc(Math.asin, (x) => Math.abs(x) <= 1),
	arccos: arc(Math.acos, (x) => Math.abs(x) <= 1),
	arctan: arc(Math.atan),
	sinh: smooth(Math.sinh),
	cosh: smooth(Math.cosh),
	tanh: smooth(Math.tanh),
	rad: smooth((x) => x * RAD),
	deg: smooth((x) => x / RAD),

	eq: comparing('='),
	neq: comparing('!='),
	lt: comparing('<'),
	gt: comparing('>'),
	leq: comparing('<='),
	geq: comparing('>='),

	rev: (_, [a]) => ({ t: 'vec', v: [...vector(a)].reverse() }),
	sort: (c, [a]) => ({ t: 'vec', v: sorted(c, vector(a)) }),
	rsort: (c, [a]) => ({ t: 'vec', v: sorted(c, vector(a)).reverse() }),
	head: (_, [a]) => vector(a)[0] ?? cannot('The range is empty'),
	tail: (_, [a]) =>
		vector(a).length ? { t: 'vec', v: vector(a).slice(1) } : cannot('The range is empty'),
	subscr: (_, args) => {
		const [a, i] = args;
		const n = i?.t === 'int' ? Number(i.v) : cannot('It needs whole numbers there');
		if (args.length > 2) return cannot('It’s used in a way that isn’t supported');
		return vector(a)[n - 1] ?? cannot('There’s no such item in the range');
	},
	find: binary((c, a, b) => {
		const at = vector(a).findIndex((x) => c.equal(x, b) === true);
		return int(at + 1);
	}),
	in: binary((c, a, b) => {
		const same = vector(b).map((x) => c.equal(a, x));
		return same.includes(true) ? ONE : same.includes(null) ? c.odd(a, b) : ZERO;
	}),
	index: (_, args) => {
		const n = args.length === 1 && args[0]!.t === 'int' ? Number(args[0]!.v) : -1;
		if (n < 0 || n > 10000) return cannot('It’s used in a way that isn’t supported');
		return { t: 'vec', v: Array.from({ length: n }, (_, i) => int(i + 1)) };
	},
	string: (_, args) => {
		const codes = args.length === 1 ? vector(args[0]) : fail('Wrong number of arguments');
		const text = codes.map((x) => (x.t === 'int' ? Number(x.v) : cannot('It needs text there')));
		return { t: 'str', v: String.fromCodePoint(...text) };
	},

	now: (c, args) => {
		if (args.length) return cannot('It’s used in a way that isn’t supported');
		const d = c.modes.now();
		const day = int(toDays(d.getFullYear(), d.getMonth() + 1, d.getDate()));
		const seconds = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
		return { t: 'date', v: c.addNum(day, c.toFloat(c.divNum(int(seconds), int(86400)))) };
	},
	date: (c, args) => {
		if (args.length === 3) {
			const [y, m, d] = integers(args).map(Number) as [number, number, number];
			if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1000 || y > 9999)
				return cannot('It has a date that isn’t supported');
			return { t: 'date', v: int(toDays(y, m, d)) };
		}
		const [a] = args;
		if (args.length === 1 && a?.t === 'date') return a.v;
		return args.length === 1 && a && isNum(a) ? { t: 'date', v: a } : c.odd(...args);
	},
	year: ofDate((d) => d.year),
	month: ofDate((d) => d.month),
	day: ofDate((d) => d.day),
	weekday: ofDate((d) => d.weekday),
	yearday: ofDate((d) => d.yearday),
	hour: ofDate((_, s) => Math.floor(s / 3600)),
	minute: ofDate((_, s) => Math.floor(s / 60) % 60),
};
/** Words Calc gives a meaning of their own. */
const CONSTANTS: Record<string, Val> = { nan: { t: 'nan' }, inf: { t: 'inf' } };

// ---------------------------------------------------------------------------
// Reading

type Token = {
	k: 'number' | 'name' | 'string' | 'date' | 'punct' | 'end';
	s: string;
	space: boolean;
};
type Node = (c: Calc) => Val;

const REPLACE: Record<string, string> = {
	'×': '*',
	'∗': '*',
	'−': '-',
	'∕': '/',
	'÷': ':',
	'≤': '<=',
	'≦': '<=',
	'≥': '>=',
	'≧': '>=',
	'∞': 'inf',
};
const SUPERSCRIPT = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const TOKEN_RE =
	/^(?:~=|<=|>=|<>|\/=|\+\/-|\\l?dots|\*\*|<<|>>|==|!=|&&&|\|\|\||!!!|&&|\|\||!!|:=|::|=>)/;
/** Tokens for things that aren't here; Calc reads them. */
const ELSEWHERE = new Set([
	'+/-',
	'\\dots',
	'\\ldots',
	'&&&',
	'|||',
	'!!!',
	'!!',
	':=',
	'::',
	'=>',
	'~=',
	'/=',
	'|',
	'{',
	'±',
]);

function tokens(text: string): Token[] {
	const out: Token[] = [];
	let i = 0;
	let space = false;
	const push = (k: Token['k'], s: string, length = s.length) => {
		out.push({ k, s, space });
		space = false;
		i += length;
	};
	while (i < text.length) {
		const rest = text.slice(i);
		const ch = rest[0]!;
		if (/[ \t\n]/.test(ch)) {
			space = true;
			i += 1;
			continue;
		}
		if (/[a-zA-Zα-ωΑ-Ω]/.test(ch)) {
			push('name', /^[a-zA-Zα-ωΑ-Ω0-9'#]*/.exec(rest)![0]);
			continue;
		}
		if (/^(?:\d|\.\d)/.test(rest)) {
			if (/^\d+:\d/.test(rest))
				cannot('It has a time or fraction in it: for times, add ;T (or ;U) at the end');
			if (/^\d+\.?0*[@'"]|^\d+#|^\d+\^\^/.test(rest)) cannot('It has a number written another way');
			push('number', /^[0-9.]+(?:[eE][-+_]?[0-9]+)?/.exec(rest)![0]);
			continue;
		}
		if (ch === '"') {
			const m = /^"((?:[^"\\]|\\[^])*)(?:"|$)/.exec(rest);
			if (m) {
				push('string', m[1]!.replace(/\\([^])/g, '$1'), m[0].length);
				continue;
			}
		}
		if (ch === '<') {
			const m = DATE_RE.exec(rest);
			if (m) {
				push('date', m[0]);
				continue;
			}
		}
		if (rest.startsWith('%%')) cannot('It has a comment in it');
		push('punct', TOKEN_RE.exec(rest)?.[0] ?? String.fromCodePoint(rest.codePointAt(0)!));
	}
	out.push({ k: 'end', s: '', space });
	return out;
}

/** Left and right binding, as `math-standard-opers` has them. */
const BINARY: Record<string, [number, number]> = {
	_: [1200, 1201],
	mod: [400, 400],
	'^': [201, 200],
	'**': [201, 200],
	'*': [196, 195],
	'/': [190, 191],
	'%': [190, 191],
	'\\': [190, 191],
	'+': [180, 181],
	'-': [180, 181],
	'<': [160, 161],
	'>': [160, 161],
	'<=': [160, 161],
	'>=': [160, 161],
	'=': [160, 161],
	'==': [160, 161],
	'!=': [160, 161],
	'&&': [110, 111],
	'||': [100, 101],
	'?': [91, 90],
};
const TESTS = new Set(['<', '>', '<=', '>=', '=', '==', '!=']);

class Reader {
	private at = 0;
	private readonly list: Token[];
	/** Inside `[…]`, a space may separate items. */
	private spaced = false;

	constructor(text: string) {
		this.list = tokens(text);
	}
	private get now() {
		return this.list[this.at]!;
	}
	private is(s: string) {
		return this.now.k === 'punct' && this.now.s === s;
	}
	private step() {
		if (this.at < this.list.length - 1) this.at += 1;
	}

	whole(): Node {
		const node = this.level(0);
		if (this.is(',')) cannot('It has a comma in a number or a sentence');
		if (this.now.k !== 'end') this.stuck('Syntax error');
		return node;
	}
	private stuck(why: string): never {
		if (this.now.k === 'punct' && ELSEWHERE.has(this.now.s))
			cannot(`It uses “${this.now.s}”, which isn’t supported`);
		return fail(why);
	}

	/** Whether what follows this token starts something (so it's not a postfix). */
	private somethingAfter() {
		const next = this.list[this.at + 1]!;
		if (next.k === 'punct') return ['-', '+', '!', '(', '[', '{'].includes(next.s);
		return next.k !== 'end' && next.k !== 'date';
	}

	private level(min: number): Node {
		let left = this.factor();
		/** `1 < 2 < 3` tests each pair. */
		let last: { right: Node } | null = null;
		for (;;) {
			const { k, s, space } = this.now;
			const op = k === 'punct' || (k === 'name' && s === 'mod') ? s : '';
			if (op === '%' && !this.somethingAfter()) {
				if (1100 < min) return left;
				this.step();
				const of = left;
				left = (c) => c.div(of(c), int(100));
				last = null;
				continue;
			}
			if (op === '!') {
				if (210 < min) return left;
				this.step();
				const of = left;
				left = (c) => FUNCTIONS.fact!(c, [of(c)]);
				last = null;
				continue;
			}
			const known = op ? BINARY[op] : undefined;
			// `[3 -4]` is two items, `[3 - 4]` one.
			const sign = this.spaced && space && (op === '-' || op === '+');
			if (sign && !this.list[this.at + 1]!.space) return left;
			if (known) {
				if (known[0] < min) return left;
				if (op === 'mod') cannot('It uses “mod”, which isn’t supported between numbers: use %');
				this.step();
				const a = left;
				if (op === '?') {
					const then = this.level(0);
					if (!this.is(':')) fail('Expected `:’');
					this.step();
					left = choose(a, then, this.level(known[1]));
					last = null;
					continue;
				}
				const b = this.level(known[1]);
				if (TESTS.has(op)) {
					const test = op === '==' ? '=' : op;
					if (last) {
						if (test === '!=') cannot('It compares several things at once');
						const from = last.right;
						left = (c) => {
							const first = a(c);
							return isZero(first) ? first : c.test(test, from(c), b(c));
						};
					} else left = (c) => c.test(test, a(c), b(c));
					last = { right: b };
					continue;
				}
				last = null;
				left = operation(op, a, b);
				continue;
			}
			// Side by side: multiplied.
			const beside = k === 'name' || k === 'number' || this.is('(') || this.is('[');
			if (!beside || 196 < min || (this.spaced && space)) return left;
			last = null;
			left = operation('*', left, this.level(195));
		}
	}

	/** Whether these brackets separate with commas (a space then multiplies). */
	private commas() {
		let depth = 0;
		for (const { k, s } of this.list.slice(this.at)) {
			if (k !== 'punct') continue;
			if (s === '[' || s === '(') depth += 1;
			else if (s === ']' || s === ')') depth -= 1;
			else if (s === ',' && depth === 1) return true;
			if (!depth) return false;
		}
		return false;
	}

	/** Whether the text has run out (asked afresh: `step` moves on). */
	private done(): boolean {
		return this.now.k === 'end';
	}

	private args(): Node[] {
		const out: Node[] = [];
		const { spaced } = this;
		this.spaced = false;
		if (!this.is(')') && this.now.k !== 'end') {
			out.push(this.level(0));
			while (this.is(',')) {
				this.step();
				out.push(this.level(0));
			}
			if (!this.is(')') && !this.done()) this.stuck('Expected `)’');
		}
		this.spaced = spaced;
		this.step();
		return out;
	}

	private factor(): Node {
		const { k, s } = this.now;
		if (k === 'number') {
			this.step();
			const m = /^(\d*)(?:\.(\d*))?(?:[eE]([-+_]?\d+))?$/.exec(s);
			if (!m || (!m[1] && !m[2])) return fail('Bad format');
			if (m[2] === undefined && m[3] === undefined && !s.includes('.')) {
				const v = int(BigInt(m[1]!));
				return () => v;
			}
			const e = Number((m[3] ?? '0').replace('_', '-'));
			if (Math.abs(e) > 100000) return cannot('The number is too large');
			return (c) => c.float(BigInt(`${m[1]}${m[2] ?? ''}`), e - (m[2]?.length ?? 0));
		}
		if (k === 'string') {
			this.step();
			const v: Vec = { t: 'vec', v: [...s].map((ch) => int(ch.codePointAt(0)!)) };
			return () => v;
		}
		if (k === 'date') {
			this.step();
			return (c) => c.date(s);
		}
		if (k === 'name') {
			this.step();
			if (this.is('(')) {
				this.step();
				const args = this.args();
				if (s === 'if') {
					if (args.length !== 3) return cannot('“if” needs three parts');
					return choose(args[0]!, args[1]!, args[2]!);
				}
				const f = Object.hasOwn(FUNCTIONS, s) ? FUNCTIONS[s]! : null;
				if (!f) return () => cannot(`The function “${s}” isn’t supported`);
				return (c) =>
					f(
						c,
						args.map((a) => a(c)),
					);
			}
			if (s.includes('#')) return symbolic(WORDS_IN_SUMS);
			const v: Val = CONSTANTS[s] ?? { t: 'words', n: ONE, v: [s] };
			return () => v;
		}
		if (this.is('-')) {
			this.step();
			const of = this.level(197);
			return (c) => c.neg(of(c));
		}
		if (this.is('+')) {
			this.step();
			return this.level(197);
		}
		if (this.is('!')) {
			this.step();
			const of = this.level(1000);
			return (c) => {
				const truth = c.truth(of(c));
				return truth === null
					? cannot('It tests something that isn’t true or false')
					: bool(!truth);
			};
		}
		if (this.is('(')) {
			const { spaced } = this;
			this.spaced = false;
			this.step();
			const inside = this.level(0);
			this.spaced = spaced;
			if (this.is(',') || this.is(';')) cannot('It has a comma in a number or a sentence');
			if (this.is('.') || this.is('\\dots')) cannot('It uses “..”, which isn’t supported');
			if (!this.is(')') && this.now.k !== 'end') return this.stuck('Expected `)’');
			this.step();
			return inside;
		}
		if (this.is('[')) {
			const { spaced } = this;
			this.spaced = !this.commas();
			this.step();
			const items: Node[] = [];
			while (!this.is(']') && this.now.k !== 'end') {
				items.push(this.level(0));
				if (this.is(';') || this.is('.')) cannot('It has a table inside a range');
				if (this.is(',')) {
					this.step();
					if (this.is(']') || this.is(',')) return fail('Expected a number');
				} else if (!this.is(']') && !this.done() && !this.now.space)
					return this.stuck('Expected `]’');
			}
			this.spaced = spaced;
			this.step();
			return (c) => ({ t: 'vec', v: items.map((x) => x(c)) });
		}
		return this.stuck('Expected a number');
	}
}

const choose =
	(test: Node, yes: Node, no: Node): Node =>
	(c) => {
		const truth = c.truth(test(c));
		if (truth === null) return cannot('It tests something that isn’t true or false');
		return truth ? yes(c) : no(c);
	};

function operation(op: string, a: Node, b: Node): Node {
	switch (op) {
		case '+':
			return (c) => c.add(a(c), b(c));
		case '-':
			return (c) => c.sub(a(c), b(c));
		case '*':
			return (c) => c.mul(a(c), b(c));
		case '/':
			return (c) => c.div(a(c), b(c));
		case '%':
			return (c) => c.mod(a(c), b(c));
		case '\\':
			return (c) => c.idiv(a(c), b(c));
		case '_':
			return (c) => FUNCTIONS.subscr!(c, [a(c), b(c)]);
		case '&&':
			return (c) => {
				const x = a(c);
				if (isZero(x)) return x;
				const y = b(c);
				return c.truth(x) === null || c.truth(y) === null
					? cannot('It tests something that isn’t true or false')
					: y;
			};
		case '||':
			return (c) => {
				const x = a(c);
				const y = b(c);
				if (isZero(x)) return y;
				return c.truth(x) === null ? cannot('It tests something that isn’t true or false') : x;
			};
		default:
			return (c) => c.pow(a(c), b(c));
	}
}

const isNumeric = (v: Val): boolean =>
	v.t === 'int' || v.t === 'float' || v.t === 'str' || (v.t === 'vec' && v.v.every(isNumeric));

/** What Calc makes of `text` (`calc-eval`). */
export function calc(text: string, modes: Partial<CalcModes> = {}): CalcResult {
	const c = new Calc({ ...DEFAULT_MODES, ...modes });
	const read = text
		.replace(/[×∗−∕÷≤≦≥≧∞]/g, (ch) => REPLACE[ch]!)
		.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (s) => `^${[...s].map((ch) => SUPERSCRIPT.indexOf(ch)).join('')}`);
	try {
		const value = new Reader(read).whole()(c);
		if (c.modes.number && !isNumeric(value)) return { error: 'Number expected' };
		return { text: c.write(value) };
	} catch (e) {
		if (e instanceof CalcError) return { error: e.message };
		if (e instanceof Symbolic && c.modes.number) return { error: 'Number expected' };
		if (e instanceof Unsupported) return { unsupported: e.message };
		// Too deep, or a number too long to write out.
		if (e instanceof RangeError) return { unsupported: 'It’s too long' };
		throw e;
	}
}
