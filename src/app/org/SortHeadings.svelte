<script lang="ts">
	// Sort the headings under one, or a file's top ones (org-sort, C-c ^).
	// Picking an order sorts them at once, with an Undo in the bar.
	import { canSort, type SortKey } from '$lib/org';
	import { app } from '../state.svelte';

	let {
		path,
		parent,
		label,
		onsorted,
	}: {
		path: string;
		/** The heading whose headings to sort (`null`: the file's top ones). */
		parent: number | null;
		label: string;
		onsorted?: () => void;
	} = $props();

	const ORDERS: { label: string; key: SortKey; reverse?: boolean }[] = [
		{ label: 'Title, A to Z', key: 'title' },
		{ label: 'Title, Z to A', key: 'title', reverse: true },
		{ label: 'State: to do, then done', key: 'todo' },
		{ label: 'Priority, highest first', key: 'priority' },
		{ label: 'Scheduled, soonest first', key: 'scheduled' },
		{ label: 'Deadline, soonest first', key: 'deadline' },
		{ label: 'Date in it, oldest first', key: 'time' },
		{ label: 'Date in it, newest first', key: 'time', reverse: true },
		{ label: 'Number it starts with', key: 'number' },
	];

	const possible = $derived.by(() => {
		void app.rev;
		const file = app.vault.file(path);
		return !!file && canSort(file.source, parent, file.index.keywords);
	});
</script>

{#if possible}
	<select
		class="input sort"
		aria-label={label}
		value=""
		onchange={(e) => {
			const order = ORDERS[Number(e.currentTarget.value)];
			e.currentTarget.value = '';
			if (order && app.sortHeadings(path, parent, order.key, order.reverse)) onsorted?.();
		}}
	>
		<option value="" disabled>{label}…</option>
		{#each ORDERS as o, i (o.label)}<option value={String(i)}>{o.label}</option>{/each}
	</select>
{/if}

<style>
	.sort {
		width: auto;
		height: 2rem;
		font-size: 0.82rem;
	}
	@media (pointer: coarse) {
		.sort {
			height: 2.4rem;
		}
	}
</style>
