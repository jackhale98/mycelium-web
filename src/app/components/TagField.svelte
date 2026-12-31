<script lang="ts">
	// Tags as chips, with a field to add more: typed, or picked from those
	// already in use (most used first), which show as you go to add one.
	import { normaliseTag } from '$lib/org';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';

	let {
		id,
		tags,
		onchange,
	}: {
		/** The field's own id, for its label. */
		id: string;
		tags: string[];
		/** The new tags; false if they couldn't be saved. */
		onchange: (tags: string[]) => boolean;
	} = $props();

	const SHOWN = 6;
	let text = $state('');
	let field = $state<HTMLInputElement>();
	/** Once it's been gone to, they stay: nothing jumps as it's left. */
	let picking = $state(false);

	/** Every tag in the notes, on files and on headings alike. */
	const inUse = $derived.by(() => {
		void app.rev;
		const uses = new Map<string, number>();
		const count = (tag: string) => uses.set(tag, (uses.get(tag) ?? 0) + 1);
		for (const { index } of app.vault.files.values()) {
			index.filetags.forEach(count);
			for (const h of index.headlines) h.tags.forEach(count);
		}
		return [...uses].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([tag]) => tag);
	});
	const offered = $derived.by(() => {
		const typed = text.trim().toLowerCase();
		const rest = inUse.filter((t) => !tags.includes(t) && t.toLowerCase().includes(typed));
		return [
			...rest.filter((t) => t.toLowerCase().startsWith(typed)),
			...rest.filter((t) => !t.toLowerCase().startsWith(typed)),
		].slice(0, SHOWN);
	});

	function add(e?: Event) {
		e?.preventDefault();
		const added = text
			.split(/[\s,:]+/)
			.map((t) => normaliseTag(t))
			.filter((t): t is string => !!t && !tags.includes(t));
		if (!added.length || onchange([...tags, ...added])) text = '';
	}
	function pick(tag: string) {
		if (onchange([...tags, tag])) text = '';
		field?.focus();
	}
</script>

<div class="tags">
	{#each tags as tag (tag)}
		<span class="tag"
			>#{tag}<button
				type="button"
				aria-label={`Remove tag ${tag}`}
				onclick={() => onchange(tags.filter((t) => t !== tag))}
				><Icon name="close" size={11} /></button
			></span
		>
	{/each}
	<form onsubmit={add}>
		<input
			{id}
			class="tag-input"
			placeholder="add tag"
			enterkeyhint="done"
			autocomplete="off"
			autocapitalize="off"
			bind:this={field}
			bind:value={text}
			onfocus={() => (picking = true)}
			onblur={() => add()}
			onkeydown={(e) => {
				// Escape gives up what's typed; with nothing typed it closes the sheet.
				if (e.key !== 'Escape' || !text) return;
				e.preventDefault();
				e.stopPropagation();
				text = '';
			}}
		/>
	</form>
	{#if picking && offered.length}
		<div class="offered" role="group" aria-label="Tags in use">
			{#each offered as tag (tag)}
				<!-- Its press doesn't take the keyboard away from the field. -->
				<button
					type="button"
					aria-label={`Add tag ${tag}`}
					onmousedown={(e) => e.preventDefault()}
					onclick={() => pick(tag)}>#{tag}</button
				>
			{/each}
		</div>
	{/if}
</div>

<style>
	.tags {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.3rem;
	}
	.tag {
		display: inline-flex;
		align-items: center;
		gap: 0.15rem;
		height: 1.6rem;
		padding: 0 0.2rem 0 0.55rem;
		border-radius: 999px;
		background: var(--accent-softer);
		color: var(--accent-strong);
		font-weight: 600;
	}
	.tag button {
		display: grid;
		place-items: center;
		width: 1.2rem;
		height: 1.2rem;
		border: 0;
		border-radius: 50%;
		background: none;
		color: inherit;
	}
	.tag button:hover {
		background: color-mix(in oklab, currentColor 15%, transparent);
	}
	.tag-input {
		width: 8rem;
		height: 1.6rem;
		padding: 0 0.55rem;
		border: 1px dashed var(--border-strong);
		border-radius: 999px;
		background: none;
		color: var(--text);
		font: inherit;
	}
	.tag-input:focus {
		border-style: solid;
		border-color: var(--accent);
		outline: none;
	}
	.offered {
		display: flex;
		flex-basis: 100%;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.offered button {
		height: 1.6rem;
		padding: 0 0.55rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: none;
		color: var(--text-2);
		font: inherit;
		font-size: 0.8rem;
	}
	.offered button:hover {
		border-color: var(--accent);
		color: var(--accent-strong);
	}
	@media (pointer: coarse) {
		.tag,
		.tag-input,
		.offered button {
			height: 2.4rem;
		}
		.offered button {
			padding: 0 0.8rem;
		}
		.tag button {
			width: 2.2rem;
			height: 2.2rem;
		}
	}
</style>
