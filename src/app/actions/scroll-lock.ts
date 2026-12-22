/// Keeps the page behind a sheet or drawer still. Shared, as they can overlap
/// (one opening as another closes): the page scrolls again, as it did before
/// the first, once the last one lets go.

let holders = 0;
let restore = () => {};

/** Stop the page scrolling; returns what lets go again. */
export function lockScroll(): () => void {
	if (holders === 0) {
		const root = document.documentElement;
		const { overflow, overscrollBehavior } = root.style;
		const bodyOverflow = document.body.style.overflow;
		root.style.overflow = 'hidden';
		root.style.overscrollBehavior = 'none';
		document.body.style.overflow = 'hidden';
		restore = () => {
			root.style.overflow = overflow;
			root.style.overscrollBehavior = overscrollBehavior;
			document.body.style.overflow = bodyOverflow;
		};
	}
	holders += 1;
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		holders -= 1;
		if (holders === 0) restore();
	};
}
