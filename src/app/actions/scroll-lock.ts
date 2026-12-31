/// Keeps the page behind a sheet or drawer still. Shared, as they can overlap
/// (one opening as another closes): the page scrolls again, as it did before
/// the first, once the last one lets go.
///
/// iOS scrolls the page to bring a field into view when it's typed in, even
/// one in a sheet over a page that can't scroll, and leaves it there. So the
/// page's place is kept too: put back whenever it moves, and once more as the
/// keyboard goes down after the sheet has closed. Not if the sheet led
/// somewhere else: that page has a place of its own.
///
/// Its place is what's at the top of the screen, not a distance scrolled: an
/// edit made in the sheet can add a line, or a bar, above it.

let holders = 0;
let release = () => {};
/** Stops watching for the keyboard of a sheet that has closed. */
let settled = () => {};
/** The page is put back where it was. */
let staying = true;

/** How long a keyboard may take to go down. */
const KEYBOARD = 700;

/** A sheet is about to scroll the page itself (to edit a heading there): leave it be. */
export function letPageMove() {
	staying = false;
	settled();
}

/**
 * What's at the top of the screen, and where: the first thing in the page
 * that starts there, then what holds it (one of them outlives an edit).
 */
function topOfScreen(): { el: Element; top: number }[] {
	const found: { el: Element; top: number }[] = [];
	let el: Element | null = document.querySelector('main');
	while (el) {
		const { top } = el.getBoundingClientRect();
		found.unshift({ el, top });
		if (top >= 0) break;
		el =
			[...el.children].find((c) => {
				const r = c.getBoundingClientRect();
				return r.height > 0 && r.bottom > 0;
			}) ?? null;
	}
	return found;
}

/** Stop the page scrolling; returns what lets go again. */
export function lockScroll(): () => void {
	if (holders === 0) {
		settled();
		staying = true;
		const root = document.documentElement;
		const { overflow, overscrollBehavior } = root.style;
		const bodyOverflow = document.body.style.overflow;
		const { scrollX: left, scrollY: top } = window;
		const page = location.href;
		const shown = topOfScreen();
		const put = () => {
			if (!staying || location.href !== page) return settled();
			const kept = top > 0 ? shown.find((s) => s.el.isConnected) : undefined;
			const to = kept ? window.scrollY + kept.el.getBoundingClientRect().top - kept.top : top;
			if (window.scrollX !== left || Math.abs(window.scrollY - to) >= 1)
				window.scrollTo({ left, top: to, behavior: 'instant' });
		};
		root.style.overflow = 'hidden';
		root.style.overscrollBehavior = 'none';
		document.body.style.overflow = 'hidden';
		window.addEventListener('scroll', put);
		release = () => {
			root.style.overflow = overflow;
			root.style.overscrollBehavior = overscrollBehavior;
			document.body.style.overflow = bodyOverflow;
			const own = ['touchstart', 'pointerdown', 'wheel', 'keydown'] as const;
			const timer = setTimeout(() => settled(), KEYBOARD);
			settled = () => {
				clearTimeout(timer);
				window.removeEventListener('scroll', put);
				for (const type of own) window.removeEventListener(type, settled, true);
				settled = () => {};
			};
			// The reader has moved on: the page is theirs to scroll.
			for (const type of own) window.addEventListener(type, settled, { capture: true, once: true });
			put();
			const vv = window.visualViewport;
			// No keyboard to wait for.
			if (!vv || vv.height > window.innerHeight - 100) settled();
		};
	}
	holders += 1;
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		holders -= 1;
		if (holders === 0) release();
	};
}
