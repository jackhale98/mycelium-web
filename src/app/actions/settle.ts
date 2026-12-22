/// A checkbox or list shows a choice before it's made. If the change is then
/// refused or fails, the control must go back to what's really set.

type Control = HTMLInputElement | HTMLSelectElement;

/** Wait for `change`, then show in `control` what's set `now`. */
export async function settle(
	control: Control,
	change: Promise<unknown>,
	now: () => string | boolean,
): Promise<void> {
	try {
		await change;
	} finally {
		const value = now();
		if (typeof value === 'string') control.value = value;
		else if (control instanceof HTMLInputElement) control.checked = value;
	}
}
