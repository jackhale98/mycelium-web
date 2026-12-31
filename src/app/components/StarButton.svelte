<script lang="ts">
	/** Adds this note or file to the favorites, or takes it out. */
	import type { RoamNode } from '$lib/org';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';

	let { path, node = null }: { path: string; node?: RoamNode | null } = $props();
	const on = $derived(app.isFavorite(path, node));
</script>

{#if app.activeVault}
	<button
		type="button"
		class="btn small icon-only star"
		aria-pressed={on}
		aria-label="Favorite"
		title={on ? 'Remove from favorites' : 'Add to favorites'}
		onclick={() => app.toggleFavorite(path, node)}><Icon name="star" size={15} /></button
	>
{/if}

<style>
	.star[aria-pressed='true'] {
		border-color: var(--border);
		background: var(--surface);
		color: var(--todo);
	}
	.star[aria-pressed='true'] :global(svg) {
		fill: currentcolor;
	}
</style>
