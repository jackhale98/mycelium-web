/// A right click on a task or heading opens its details (so does the menu
/// key). The browser's own menu still comes up where it's the useful one: on
/// selected text (to copy it), on a link or a picture in the text, and with Shift held.
/// Touch is left alone: a long press has its own meanings.

export interface DetailsOptions {
	open: () => void;
	/** The task itself is a link here: a right click on it means the task. */
	links?: boolean;
}

export function details(node: HTMLElement, options: DetailsOptions) {
	/** As the button went down: macOS selects the word under it before the menu event. */
	let press: { touch: boolean; selected: boolean } | null = null;
	const selected = () => {
		const s = getSelection();
		return !!s && !s.isCollapsed && s.containsNode(node, true);
	};
	const down = (e: PointerEvent) =>
		(press = { touch: e.pointerType === 'touch', selected: selected() });
	const menu = (e: MouseEvent) => {
		const was = press;
		press = null;
		const type = (e as Partial<PointerEvent>).pointerType;
		if (type === 'touch' || (was?.touch && type !== 'mouse')) return;
		if (was && (e.shiftKey || was.selected)) return;
		const target = e.target as Element;
		if (target.closest('input, textarea, select, img, [data-own-menu]')) return;
		if (!options.links && target.closest('a[href]')) return;
		e.preventDefault();
		if (selected()) getSelection()?.removeAllRanges();
		options.open();
	};
	node.addEventListener('pointerdown', down, true);
	node.addEventListener('contextmenu', menu);
	return {
		update(next: DetailsOptions) {
			options = next;
		},
		destroy() {
			node.removeEventListener('pointerdown', down, true);
			node.removeEventListener('contextmenu', menu);
		},
	};
}
