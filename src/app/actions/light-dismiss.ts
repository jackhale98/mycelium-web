/// Closes a popover on a press anywhere else, and (with `scroll`) as the page
/// behind it moves, as it doesn't move with it. Browsers close an "auto"
/// popover on a press outside by themselves, but not all of them, and not
/// everywhere on the page: Safari on iPhones takes no notice of a tap on text.

export function lightDismiss(
	node: HTMLElement,
	options: {
		/** Its button, which opens and closes it itself. */ opener?: HTMLElement | undefined;
		scroll?: boolean;
	} = {},
) {
	let { opener, scroll = false } = options;
	const inside = (e: Event) => {
		const at = e.target as Node | null;
		return !!at && (node.contains(at) || !!opener?.contains(at));
	};
	const press = (e: Event) => {
		if (!inside(e)) node.hidePopover();
	};
	const moved = (e: Event) => {
		if (scroll && !node.contains(e.target as Node)) node.hidePopover();
	};
	const forget = () => {
		window.removeEventListener('pointerdown', press, true);
		window.removeEventListener('scroll', moved, true);
	};
	const toggle = (e: Event) => {
		forget();
		if ((e as ToggleEvent).newState !== 'open') return;
		window.addEventListener('pointerdown', press, true);
		window.addEventListener('scroll', moved, true);
	};
	node.addEventListener('toggle', toggle);
	return {
		update(next: typeof options) {
			({ opener, scroll = false } = next);
		},
		destroy() {
			forget();
			node.removeEventListener('toggle', toggle);
		},
	};
}
