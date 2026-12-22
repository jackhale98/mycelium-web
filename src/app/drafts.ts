/// Text typed in an editor that hasn't reached the vault yet (it follows a
/// moment after the last key). Anything about to save, leave or switch vaults
/// hands it over first.

import { mergeText } from '$lib/git/merge';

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

/**
 * The file changed elsewhere (a sync, another tab) while it was being typed
 * in: both changes. Where they touch the same lines, what was typed comes
 * first and the other version follows, so neither is lost.
 */
export function keepBoth(base: string, typed: string, now: string): string {
	return mergeText(base, typed, now)
		.hunks.map(({ ok, conflict }) => {
			if (!conflict) return ok ?? '';
			const { ours, theirs } = conflict;
			const gap = ours && theirs && !ours.endsWith('\n') ? '\n' : '';
			return ours + gap + theirs;
		})
		.join('');
}
