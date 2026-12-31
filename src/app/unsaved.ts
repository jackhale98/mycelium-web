/// Edits on their way to storage. Saving takes a moment, and a page being
/// closed isn't given one: what's still under way is noted in localStorage
/// (which is written at once) and put back when the vault is next opened.

import { keepBoth } from './drafts';

export interface UnsavedEdit {
	path: string;
	text: string;
	/** What storage may hold instead: the text before, and versions saved in between. */
	from: (string | null)[];
	/** False for files beside the notes (archives). */
	inVault: boolean;
}

const KEY = 'mycelium:unsaved:';

export class Unsaved {
	#edits = new Map<string, UnsavedEdit>();

	/** `path` is being saved with `text`. Call the result once it's in storage. */
	add(path: string, was: string | null, text: string | null, inVault = true): () => void {
		if (text === null) {
			this.#edits.delete(path);
			return () => undefined;
		}
		const before = this.#edits.get(path);
		const from = before ? [...before.from, before.text] : [was];
		const edit: UnsavedEdit = { path, text, from, inVault };
		this.#edits.set(path, edit);
		return () => {
			const now = this.#edits.get(path);
			if (now === edit) this.#edits.delete(path);
			else if (now) now.from = now.from.slice(Math.max(0, now.from.lastIndexOf(text)));
		};
	}

	/** `path` was replaced (a discard, a pull): an edit before that isn't to come back. */
	forget(path: string) {
		this.#edits.delete(path);
	}

	clear() {
		this.#edits.clear();
	}

	get size() {
		return this.#edits.size;
	}

	/** Note what isn't saved yet, if anything. */
	note(vault: string) {
		if (!this.#edits.size) return;
		try {
			localStorage.setItem(KEY + vault, JSON.stringify([...this.#edits.values()]));
		} catch {
			// No storage, or too much for it: saving may still make it in time.
		}
	}
}

/** Everything noted for `vault` is saved now. */
export function forgetNoted(vault: string) {
	try {
		localStorage.removeItem(KEY + vault);
	} catch {
		// Nothing was noted, then.
	}
}

/** What was noted for `vault` when its page closed. */
export function notedEdits(vault: string): UnsavedEdit[] {
	try {
		const list: unknown = JSON.parse(localStorage.getItem(KEY + vault) ?? '[]');
		return (Array.isArray(list) ? (list as UnsavedEdit[]) : []).filter(
			(e) => typeof e?.path === 'string' && typeof e.text === 'string' && Array.isArray(e.from),
		);
	} catch {
		return [];
	}
}

/** The text a noted edit gives a file that now says `now`; null if it's there already. */
export function putBack(edit: UnsavedEdit, now: string | null): string | null {
	if (now === edit.text) return null;
	// Gone, or as it was: the edit simply hadn't been saved.
	if (now === null || edit.from.includes(now)) return edit.text;
	const merged = keepBoth(edit.from[0] ?? '', edit.text, now);
	return merged === now ? null : merged;
}
