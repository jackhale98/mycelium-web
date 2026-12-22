/// A key pressed while composing a word (Japanese, Chinese or Korean input)
/// belongs to the input method: its Enter confirms the word and its arrows
/// choose between words. (Safari ends the composition first, and marks that
/// Enter only by its old key code.)

export const composing = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229;

/**
 * Whether the editor a key is pressed in has its suggestions or search open,
 * which Escape closes. Ask as the key goes down (in the capture phase): by the
 * time it reaches the page, the editor has closed them.
 */
export function editorHasPopup(e: KeyboardEvent): boolean {
	const target = e.composedPath()[0];
	const editor = target instanceof HTMLElement ? target.closest('.cm-editor') : null;
	return !!editor?.querySelector('.cm-tooltip-autocomplete, .cm-panel');
}
