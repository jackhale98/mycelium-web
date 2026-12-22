/// Text typed in an editor that hasn't reached the vault yet (it follows a
/// moment after the last key). Anything about to save, leave or switch vaults
/// hands it over first.

const drafts = new Set<() => void>();

/** Register an open editor's save. Returns how to take it away again. */
export function keepDraft(save: () => void): () => void {
	drafts.add(save);
	return () => drafts.delete(save);
}

/** Put what's been typed so far into the vault. */
export function saveDrafts() {
	for (const save of drafts) save();
}
