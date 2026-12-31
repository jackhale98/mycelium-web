<script lang="ts">
	/** Says a task has notes, or how far its checklist is; opens them under it. */
	import Icon from './Icon.svelte';

	let {
		title,
		checklist,
		open,
		controls,
		ontoggle,
	}: {
		title: string;
		checklist: { done: number; total: number } | null;
		open: boolean;
		/** The id of what it opens. */
		controls: string;
		ontoggle: () => void;
	} = $props();
</script>

<button
	type="button"
	class="has-notes"
	class:complete={checklist && checklist.done === checklist.total}
	aria-expanded={open}
	aria-controls={open ? controls : undefined}
	aria-label={`Notes of “${title}”${checklist ? `: ${checklist.done}/${checklist.total} done` : ''}`}
	title={open ? 'Hide the notes' : 'Show the notes'}
	onclick={ontoggle}
	>{#if checklist}<Icon
			name="checkSquare"
			size={13}
		/>{checklist.done}/{checklist.total}{:else}<Icon name="notes" size={13} />{/if}</button
>

<style>
	.has-notes {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		min-height: 1.35rem;
		margin-left: 0.15rem;
		padding: 0 0.35rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
		font-size: 0.76rem;
		font-variant-numeric: tabular-nums;
		font-weight: 600;
		line-height: 1;
		vertical-align: -0.12em;
	}
	.has-notes.complete {
		color: var(--done);
	}
	.has-notes:hover,
	.has-notes[aria-expanded='true'] {
		background: var(--accent-soft);
		color: var(--accent-strong);
	}
	@media (pointer: coarse) {
		/* Easy to tap, without making the line taller. */
		.has-notes::after {
			position: absolute;
			inset: -0.7rem -0.45rem;
			content: '';
		}
	}
</style>
