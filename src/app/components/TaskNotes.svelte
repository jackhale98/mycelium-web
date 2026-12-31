<script lang="ts">
	/** A task's notes, opened under it in the agenda (org-agenda's entry text). */
	import EntryText from '../org/EntryText.svelte';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';

	let { path, pos, title, id }: { path: string; pos: number; title: string; id: string } = $props();
</script>

<div class="task-notes" {id} data-own-menu role="group" aria-label={`Notes of “${title}”`}>
	<div class="prose text"><EntryText {path} {pos} /></div>
	<button
		type="button"
		class="edit"
		aria-haspopup="dialog"
		onclick={() => (app.headingSheet = { path, pos, notes: true })}
		><Icon name="edit" size={13} />Edit notes</button
	>
</div>

<style>
	.task-notes {
		padding: 0.55rem 0.9rem 0.4rem;
		border-left: 3px solid var(--border-strong);
		border-radius: 0 10px 10px 0;
		background: var(--surface-2);
	}
	.text {
		max-height: 22rem;
		overflow: auto;
		font-size: 0.95rem;
		line-height: 1.5;
	}
	.text :global(> :first-child) {
		margin-top: 0;
	}
	.text :global(> :last-child) {
		margin-bottom: 0;
	}
	.edit {
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		min-height: 1.9rem;
		margin-left: -0.35rem;
		padding: 0 0.35rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
		font-size: 0.78rem;
		font-weight: 600;
	}
	.edit:hover {
		color: var(--accent);
	}
	@media (pointer: coarse) {
		.edit {
			min-height: 2.75rem;
			font-size: 0.85rem;
		}
	}
</style>
