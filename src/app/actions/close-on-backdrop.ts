/// A tap on a dialog's backdrop closes it. The press must start there too:
/// dragging a text selection out of a field ends with a click on the backdrop,
/// and that must not throw away what was typed.

export function closeOnBackdrop(node: HTMLDialogElement, close: () => void) {
	let pressed = false;
	const down = (e: PointerEvent) => (pressed = e.target === node);
	const click = (e: MouseEvent) => {
		if (pressed && e.target === node) close();
		pressed = false;
	};
	node.addEventListener('pointerdown', down);
	node.addEventListener('click', click);
	return {
		destroy() {
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('click', click);
		},
	};
}
