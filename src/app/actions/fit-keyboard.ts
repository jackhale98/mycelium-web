/// Keep a bottom sheet inside the part of the screen the on-screen keyboard
/// leaves visible, and move it there smoothly. Neither iOS nor Android
/// resizes the page for the keyboard, so a sheet pinned to the bottom would
/// sit behind it; and they report its size in one step, once it's up, so a
/// sheet simply put there would jump by the keyboard's height.
///
/// So: a sheet that opens with a field focused starts out above where the
/// keyboard was last time (`typing`), and rises once, with it. Any other
/// change of the keyboard's height glides from where the sheet is drawn.

/** The keyboard's rise, near enough on both systems. */
const GLIDE = { duration: 280, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' };
/** How long to wait for a keyboard that was expected. */
const EXPECT = 700;

const KEY = 'mycelium:keyboard';
/** The keyboard's height as last seen with the screen this wide (portrait and landscape differ). */
function remembered(): number {
	try {
		const { w, h } = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return w === window.innerWidth && h > 100 && h < window.innerHeight * 0.7 ? h : 0;
	} catch {
		return 0;
	}
}
function remember(h: number) {
	try {
		if (h) localStorage.setItem(KEY, JSON.stringify({ w: window.innerWidth, h }));
		else localStorage.removeItem(KEY);
	} catch {
		// Not remembered: it glides instead.
	}
}

export function fitKeyboard(
	node: HTMLElement,
	options: { /** It opens with a text field focused. */ typing?: boolean } = {},
) {
	const vv = window.visualViewport;
	if (!vv) return;
	const phone = () => matchMedia('(max-width: 720px)').matches;
	let kb = 0;
	let vvh = 0;
	let expecting: ReturnType<typeof setTimeout> | null = null;

	function place(keyboard: number, height: number) {
		if (keyboard === kb && height === vvh) return;
		const open = node.getClientRects().length > 0;
		const from = open ? node.getBoundingClientRect().top : 0;
		const moved = keyboard !== kb;
		kb = keyboard;
		vvh = height;
		node.style.setProperty('--kb', `${keyboard}px`);
		node.style.setProperty('--vvh', `${height}px`);
		// (A sheet being pulled down follows the finger.)
		if (!open || !moved || node.style.transform) return;
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		// From where it's drawn now, even part-way through opening.
		for (const a of node.getAnimations()) a.cancel();
		const by = from - node.getBoundingClientRect().top;
		if (Math.abs(by) > 1)
			node.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], GLIDE);
	}

	const update = () => {
		// Only phones use the bottom-sheet layout.
		if (!phone()) {
			node.style.removeProperty('--kb');
			node.style.removeProperty('--vvh');
			kb = vvh = 0;
			return;
		}
		const keyboard = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
		if (keyboard > 100) {
			if (expecting) clearTimeout(expecting);
			expecting = null;
			if (vv.offsetTop < 1) remember(keyboard);
		} else if (expecting) return; // on its way
		place(keyboard, Math.round(vv.height));
	};

	/** Opening: go straight to where the keyboard will leave room. */
	function expect() {
		const h = remembered();
		if (!options.typing || !phone() || vv!.height < window.innerHeight - 100 || !h) return;
		if (!matchMedia('(pointer: coarse)').matches) return;
		if (expecting) clearTimeout(expecting);
		expecting = setTimeout(() => {
			// It didn't come (a hardware keyboard): down to the bottom, and don't guess again.
			expecting = null;
			remember(0);
			update();
		}, EXPECT);
		kb = h;
		vvh = Math.round(vv!.height - h);
		node.style.setProperty('--kb', `${kb}px`);
		node.style.setProperty('--vvh', `${vvh}px`);
	}
	const watch = new MutationObserver(() => {
		if (node.hasAttribute('open')) expect();
		else {
			if (expecting) clearTimeout(expecting);
			expecting = null;
			update();
		}
	});
	watch.observe(node, { attributes: true, attributeFilter: ['open'] });

	update();
	vv.addEventListener('resize', update);
	vv.addEventListener('scroll', update);
	return {
		destroy() {
			watch.disconnect();
			if (expecting) clearTimeout(expecting);
			vv.removeEventListener('resize', update);
			vv.removeEventListener('scroll', update);
		},
	};
}
