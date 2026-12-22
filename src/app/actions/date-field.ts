/// A date (or date and time) field that changes something as soon as a date is
/// chosen. Browsers report a change at every key while a date is typed, when
/// it's still half a date (the year 0002) or none: typed dates are held until
/// Enter or leaving the field, and an empty field isn't a date to set (removing
/// one has a button). A date picked from the browser's calendar applies at once.

export interface DateField {
	/** The date there now: an empty or half-typed field goes back to it. */
	value: string;
	/** Apply a date; `false` if it couldn't be (the field goes back). */
	commit: (value: string) => boolean | void;
	/**
	 * Told of a whole date that's typed but not applied (null: none). Given
	 * this, leaving the field doesn't apply it: whoever listens offers a button.
	 */
	ontyped?: (value: string | null) => void;
}

const whole = (value: string) => /^[1-9]\d{3}-\d\d-\d\d(?:T\d\d:\d\d.*)?$/.test(value);

/** Keys that move on or open the calendar rather than type. */
const NOT_TYPING = new Set(['Tab', 'Shift', 'Escape', 'Enter', ' ', 'F4']);

export function dateField(node: HTMLInputElement, options: DateField) {
	let opts = options;
	let typing = false;
	node.max = node.type === 'date' ? '9999-12-31' : '9999-12-31T23:59';

	function apply() {
		typing = false;
		opts.ontyped?.(null);
		const { value } = node;
		if (value === opts.value) return;
		if (!whole(value) || opts.commit(value) === false) node.value = opts.value;
	}
	const keydown = (e: KeyboardEvent) => {
		if (e.key === 'Enter' && typing) {
			e.preventDefault();
			apply();
		} else if (!NOT_TYPING.has(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) typing = true;
	};
	const change = () => {
		if (!typing) apply();
		else opts.ontyped?.(whole(node.value) && node.value !== opts.value ? node.value : null);
	};
	const blur = () => {
		if (typing && !opts.ontyped) apply();
	};
	node.addEventListener('keydown', keydown);
	node.addEventListener('change', change);
	node.addEventListener('blur', blur);
	return {
		update(next: DateField) {
			opts = next;
		},
		destroy() {
			node.removeEventListener('keydown', keydown);
			node.removeEventListener('change', change);
			node.removeEventListener('blur', blur);
		},
	};
}
