/// Tabs on the same vault: one edits, the others follow. Every tab keeps the
/// vault in memory, and a save writes a whole file, so two tabs editing the
/// same note would overwrite each other. The tab that opened a vault last
/// (or was asked to, with "Edit here") claims it; the others are told, save
/// what was typed, say so and stop writing, and reload from this browser's
/// storage whenever the editing tab says it saved, so they're never stale.

export type TabMessage =
	/** A tab now edits this vault; any other on it follows. */
	| { type: 'claim'; vault: string; tab: string }
	/** The tab that edited this vault has saved everything it had, and follows now. */
	| { type: 'released'; vault: string; tab: string }
	/** The editing tab wrote to this vault (notes, commits, sync, settings). */
	| { type: 'changed'; vault: string; tab: string };

const CHANNEL = 'mycelium-tabs';
/** How long to wait for the other tab's last save: it may be closed, or frozen. */
const HANDOVER = 1500;

export class TabLink {
	readonly id = crypto.randomUUID();
	#channel: BroadcastChannel | null = null;
	/** Claims waiting for the tab that had the vault, by vault. */
	#waiting = new Map<string, { answer: Promise<boolean>; done: (released: boolean) => void }>();

	constructor(onMessage: (message: TabMessage) => void) {
		if (typeof BroadcastChannel === 'undefined') return;
		this.#channel = new BroadcastChannel(CHANNEL);
		this.#channel.onmessage = (e: MessageEvent<TabMessage>) => {
			if (!e.data || e.data.tab === this.id) return;
			if (e.data.type === 'released') this.#waiting.get(e.data.vault)?.done(true);
			else onMessage(e.data);
		};
	}

	/**
	 * Take a vault over. Resolves to `true` once a tab that was editing it has
	 * saved its last changes, or to `false` if none answers.
	 */
	claim(vault: string): Promise<boolean> {
		if (!this.#channel) return Promise.resolve(false);
		this.#post({ type: 'claim', vault, tab: this.id });
		const waiting = this.#waiting.get(vault);
		if (waiting) return waiting.answer;
		let done!: (released: boolean) => void;
		const answer = new Promise<boolean>((resolve) => (done = resolve)).finally(() => {
			clearTimeout(timer);
			this.#waiting.delete(vault);
		});
		const timer = setTimeout(() => done(false), HANDOVER);
		this.#waiting.set(vault, { answer, done });
		return answer;
	}

	released(vault: string) {
		this.#post({ type: 'released', vault, tab: this.id });
	}

	changed(vault: string) {
		this.#post({ type: 'changed', vault, tab: this.id });
	}

	#post(message: TabMessage) {
		try {
			this.#channel?.postMessage(message);
		} catch {
			// Closed (the page is going away): nothing to tell.
		}
	}
}
