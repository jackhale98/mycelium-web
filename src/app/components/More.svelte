<script lang="ts">
	// The less used part of a form. On a phone it waits behind one row that
	// says what's in it; on wider screens, where there's room, it just shows.
	import { MediaQuery } from 'svelte/reactivity';
	import type { Snippet } from 'svelte';
	import Icon from './Icon.svelte';

	let { hint, children }: { /** What's in it, in a few words. */ hint: string; children: Snippet } =
		$props();

	const phone = new MediaQuery('(max-width: 720px)');
	let open = $state(false);
	const uid = $props.id();
</script>

{#if phone.current}
	<button
		type="button"
		class="more-row"
		aria-expanded={open}
		aria-controls={open ? uid : undefined}
		onclick={() => (open = !open)}
	>
		<span class="words"><strong>More options</strong><span class="hint">{hint}</span></span>
		<span class="arrow" class:open><Icon name="chevronDown" size={18} /></span>
	</button>
	{#if open}<div class="inside" id={uid}>{@render children()}</div>{/if}
{:else}
	{@render children()}
{/if}

<style>
	.more-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		width: 100%;
		min-height: 3.25rem;
		padding: 0.4rem 0.85rem;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--surface-2);
		color: var(--text);
		text-align: left;
	}
	.words {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	strong {
		font-size: 0.9rem;
		font-weight: 650;
	}
	.hint {
		color: var(--text-muted);
		font-size: 0.78rem;
	}
	.arrow {
		display: grid;
		color: var(--text-muted);
		transition: transform 0.18s var(--ease);
	}
	.arrow.open {
		transform: rotate(180deg);
	}
	.inside {
		display: contents;
	}
</style>
