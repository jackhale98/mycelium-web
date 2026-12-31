/// Which tasks in an agenda list or board have their notes showing under them.

import { SvelteSet } from 'svelte/reactivity';
import { checklistOf } from '$lib/org';
import type { AgendaItem } from '$lib/vault/vault';
import { app } from './state.svelte';

export class OpenNotes {
	readonly #opened = new SvelteSet<string>();

	/** By name, not place: an edit above moves a task along. */
	#name(item: AgendaItem): string {
		return item.id ?? [item.file, ...item.olp, item.title].join('\u0000');
	}

	/** What's written under a task: how far its checklist is, and whether it's showing. */
	of(item: AgendaItem) {
		const text = app.entryText(item.file, item.pos);
		return text ? { checklist: checklistOf(text), open: this.#opened.has(this.#name(item)) } : null;
	}

	toggle(item: AgendaItem) {
		const name = this.#name(item);
		if (!this.#opened.delete(name)) this.#opened.add(name);
	}
}
