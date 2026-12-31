/// A text area as tall as what's in it, so it never scrolls inside a sheet
/// that scrolls. `value` is only there to measure again when it's set from code.

export function autogrow(node: HTMLTextAreaElement, _value?: string) {
	const fit = () => {
		node.style.height = 'auto';
		// (The borders aren't in scrollHeight.)
		node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`;
	};
	fit();
	node.addEventListener('input', fit);
	// A turned phone, or a larger text size, wraps it differently.
	let width = node.offsetWidth;
	const watch = new ResizeObserver(() => {
		if (node.offsetWidth === width) return;
		width = node.offsetWidth;
		fit();
	});
	watch.observe(node);
	return {
		update: fit,
		destroy() {
			node.removeEventListener('input', fit);
			watch.disconnect();
		},
	};
}
