/// Footnotes: a reference and its definition lead to each other. The address
/// bar holds the page, so a plain `#fn-1` link would leave the note; and a
/// note can be on screen twice (split view, a transclusion), so the other end
/// is looked for as near the link as possible.

import { tick } from 'svelte';
import { app } from '../state.svelte';
import { folds } from '../folds.svelte';
import { href, router } from '../router.svelte';

/** The element with that ID nearest to `from`. */
function nearest(from: HTMLElement, id: string): HTMLElement | null {
	const selector = `[id="${CSS.escape(id)}"]`;
	for (let el = from.parentElement; el; el = el.parentElement) {
		const found = el.querySelector<HTMLElement>(selector);
		if (found) return found;
	}
	return null;
}

/** On a click: go to the other end of a footnote, unfolding `path` if it's folded away. */
export async function followFootnote(e: MouseEvent, id: string, path: string) {
	e.preventDefault();
	const link = e.currentTarget as HTMLElement;
	let to = nearest(link, id);
	if (!to) {
		const source = app.vault.file(path)?.source;
		if (source) folds.setGlobal(path, source, 'all');
		await tick();
		to = nearest(link, id);
	}
	if (!to) {
		// On a heading's own page, the other end may be elsewhere in its file.
		const node = app.vault.fileNode(path);
		const page = node ? href.node(node.id) : href.file(path);
		router.go(page);
		for (let i = 0; !to && i < 60; i += 1) {
			await new Promise((done) => requestAnimationFrame(done));
			const all = document.querySelectorAll<HTMLElement>(`[id="${CSS.escape(id)}"]`);
			to = all.length ? all[all.length - 1]! : null;
		}
		if (!to) return;
	}
	to.scrollIntoView({ block: 'center' });
	(to.matches('a') ? to : to.querySelector<HTMLElement>('a'))?.focus({ preventScroll: true });
}
