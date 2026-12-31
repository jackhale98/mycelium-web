<script lang="ts">
	// A note's org-roam details: rename it (updating links that used the old
	// title), its tags, aliases, refs and properties, and, for a heading note, extracting it
	// into a note of its own.
	import { closeOnBackdrop } from '../actions/close-on-backdrop';
	import { sheetGestures } from '../actions/sheet-gestures';
	import { fitKeyboard } from '../actions/fit-keyboard';
	import { href, router } from '../router.svelte';
	import { canSort, getFiletags } from '$lib/org';
	import SortHeadings from '../org/SortHeadings.svelte';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';
	import More from './More.svelte';
	import PropertiesEditor from './PropertiesEditor.svelte';
	import TabRefused from './TabRefused.svelte';
	import TagField from './TagField.svelte';

	type Key = 'ROAM_ALIASES' | 'ROAM_REFS';

	let dialog: HTMLDialogElement | undefined = $state();
	let title = $state('');
	let updateLinks = $state(true);
	/** What's typed for a new one; null until Add is pressed. */
	let typed = $state<Record<Key, string | null>>({ ROAM_ALIASES: null, ROAM_REFS: null });
	let leaveLink = $state(true);
	let notice = $state<string | null>(null);

	const target = $derived(app.noteSheet);
	const node = $derived.by(() => {
		void app.rev;
		return target ? (app.vault.node(target.id) ?? null) : null;
	});
	const aliases = $derived.by(() => {
		void app.rev;
		return target ? app.roamValues(target.id, 'ROAM_ALIASES') : [];
	});
	const refs = $derived.by(() => {
		void app.rev;
		return target ? app.roamValues(target.id, 'ROAM_REFS') : [];
	});
	/** Its own tags, not those it inherits. */
	const tags = $derived.by(() => {
		void app.rev;
		if (!node) return [];
		if (node.level > 0) return app.heading(node.file, node.pos)?.tags ?? [];
		return getFiletags(app.vault.file(node.file)?.source ?? '');
	});
	const inherited = $derived(node ? node.tags.filter((t) => !tags.includes(t)) : []);
	const renamed = $derived(!!node && !!title.trim() && title.trim() !== node.title);
	const named = $derived.by(() => {
		void app.rev;
		return node ? app.linksNamed(node.id, node.title) : [];
	});
	const sortable = $derived.by(() => {
		void app.rev;
		const file = node && app.vault.file(node.file);
		return !!file && canSort(file.source, node.level === 0 ? null : node.pos, file.index.keywords);
	});
	const linkCount = $derived(named.reduce((n, f) => n + f.count, 0));

	$effect(() => {
		if (!dialog) return;
		if (target && !dialog.open) {
			title = node?.title ?? '';
			notice = null;
			typed = { ROAM_ALIASES: null, ROAM_REFS: null };
			dialog.showModal();
		} else if (!target && dialog.open) dialog.close();
	});
	// The note went away (extracted elsewhere, deleted): close.
	$effect(() => {
		if (target && !node) app.noteSheet = null;
	});

	function close() {
		app.noteSheet = null;
	}

	function rename(e: SubmitEvent) {
		e.preventDefault();
		if (!node || !renamed) return;
		const count = updateLinks ? linkCount : 0;
		if (!app.renameNode(node.id, title, updateLinks)) return;
		notice = count ? `Renamed, and updated ${count} link${count === 1 ? '' : 's'}.` : 'Renamed.';
	}

	function add(key: Key, e?: Event) {
		e?.preventDefault();
		const value = typed[key]?.trim();
		if (!node || !value) return;
		const list = key === 'ROAM_ALIASES' ? aliases : refs;
		if (app.setRoamValues(node.id, key, [...list, value])) typed[key] = '';
	}

	function remove(key: Key, value: string) {
		if (!node) return;
		const list = key === 'ROAM_ALIASES' ? aliases : refs;
		app.setRoamValues(
			node.id,
			key,
			list.filter((v) => v !== value),
		);
	}

	function extract() {
		if (!node || node.level === 0) return;
		const id = app.extractNode(node.file, node.pos, leaveLink);
		if (!id) {
			if (!app.follower) notice = 'Couldn’t extract it.';
			return;
		}
		close();
		router.go(href.node(id));
	}

	const isUrl = (ref: string) => /^https?:\/\//.test(ref);
</script>

{#snippet values(v: {
	key: Key;
	title: string;
	one: string;
	list: string[];
	hint: string;
	placeholder: string;
})}
	<section class="group" aria-labelledby={`ns-${v.one}`}>
		<div class="head">
			<h3 class="label" id={`ns-${v.one}`}>{v.title}</h3>
			{#if typed[v.key] === null}
				<button
					type="button"
					class="btn small"
					aria-label={`Add ${v.one}`}
					onclick={() => (typed[v.key] = '')}><Icon name="plus" size={14} />Add</button
				>
			{/if}
		</div>
		{#if v.list.length}
			<ul class="chips">
				{#each v.list as value (value)}
					<li>
						{#if isUrl(value)}<a href={value} target="_blank" rel="noopener noreferrer">{value}</a
							>{:else}{value}{/if}<button
							type="button"
							aria-label={`Remove ${v.one} ${value}`}
							onclick={() => remove(v.key, value)}><Icon name="close" size={12} /></button
						>
					</li>
				{/each}
			</ul>
		{/if}
		{#if typed[v.key] !== null}
			<form class="row" onsubmit={(e) => add(v.key, e)}>
				<!-- svelte-ignore a11y_autofocus (just asked for) -->
				<input
					autofocus
					class="input"
					aria-label={`New ${v.one}`}
					aria-describedby={`ns-${v.one}-hint`}
					placeholder={v.placeholder}
					bind:value={typed[v.key]}
					autocomplete="off"
				/>
				<button class="btn small" disabled={!typed[v.key]?.trim()}>Add</button>
			</form>
			<p class="hint" id={`ns-${v.one}-hint`}>{v.hint}</p>
		{/if}
	</section>
{/snippet}

<dialog
	use:sheetGestures
	use:closeOnBackdrop={close}
	bind:this={dialog}
	class="sheet"
	aria-labelledby="ns-title"
	use:fitKeyboard
	onclose={() => {
		close();
	}}
>
	{#if node}
		<div class="body">
			<header>
				<h2 id="ns-title">Note details</h2>
				<button type="button" class="x" aria-label="Close" onclick={close}
					><Icon name="close" size={16} /></button
				>
			</header>

			<form class="group" onsubmit={rename}>
				<label class="label" for="ns-name">Title</label>
				<div class="row">
					<input id="ns-name" class="input" bind:value={title} autocomplete="off" />
					{#if renamed}<button class="btn small primary">Rename</button>{/if}
				</div>
				{#if renamed && linkCount}
					<label class="check">
						<input type="checkbox" bind:checked={updateLinks} />
						Also update {linkCount} link{linkCount === 1 ? '' : 's'} that say “{node.title}” ({named.length}
						note{named.length === 1 ? '' : 's'})
					</label>
				{/if}
			</form>

			<div class="group">
				<label class="label" for="ns-tags">Tags</label>
				<TagField id="ns-tags" {tags} onchange={(next) => app.setNoteTags(node.id, next)} />
				{#if inherited.length}
					<p class="hint">Also {inherited.map((t) => `#${t}`).join(', ')}, from above it.</p>
				{/if}
			</div>

			{@render values({
				key: 'ROAM_ALIASES',
				title: 'Aliases',
				one: 'alias',
				list: aliases,
				hint: 'Other names for this note: links and search find it by these too.',
				placeholder: 'Another name',
			})}
			{@render values({
				key: 'ROAM_REFS',
				title: 'Refs',
				one: 'ref',
				list: refs,
				hint: 'What this note is about: a web page, or a citation key such as @smith2020.',
				placeholder: 'https://… or @citekey',
			})}

			<More
				hint={['Properties', sortable && 'order', node.level > 0 && 'its own note']
					.filter((x) => !!x)
					.join(', ')}
			>
				<section class="group" aria-labelledby="ns-props">
					<h3 class="label" id="ns-props">Properties</h3>
					<PropertiesEditor path={node.file} owner={node.level === 0 ? null : node.pos} />
				</section>

				{#if sortable}
					<section class="group" aria-labelledby="ns-sort">
						<h3 class="label" id="ns-sort">Order</h3>
						<p class="hint">Sort its headings, each with everything under it.</p>
						<div class="row">
							<SortHeadings
								path={node.file}
								parent={node.level === 0 ? null : node.pos}
								label="Sort headings"
								onsorted={() => (notice = 'Sorted.')}
							/>
						</div>
					</section>
				{/if}

				{#if node.level > 0}
					<section class="group" aria-labelledby="ns-extract">
						<h3 class="label" id="ns-extract">Its own note</h3>
						<p class="hint">
							Move this heading and everything under it into a new note, as org-roam’s
							extract-subtree does. It keeps its ID, so links to it still work.
						</p>
						<label class="check">
							<input type="checkbox" bind:checked={leaveLink} />
							Leave a link where it was
						</label>
						<button type="button" class="btn small" onclick={extract}
							>Extract into its own note</button
						>
					</section>
				{/if}
			</More>

			{#if notice}<p class="notice" role="status">{notice}</p>{/if}
			<TabRefused />
		</div>
	{/if}
</dialog>

<style>
	.sheet {
		width: min(32rem, calc(100vw - 2rem));
		max-height: min(90dvh, 48rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 18px;
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow-lg);
	}
	.sheet::backdrop {
		background: rgb(20 18 12 / 0.4);
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		padding: 1rem 1.25rem 1.25rem;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	h2 {
		margin: 0;
		font-size: 1.02rem;
	}
	.x {
		display: grid;
		place-items: center;
		width: 2.2rem;
		height: 2.2rem;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--text-muted);
	}
	.group {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		padding-top: 0.8rem;
		border-top: 1px solid var(--border);
	}
	header + .group {
		padding-top: 0;
		border-top: 0;
	}
	.label {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 650;
	}
	.hint {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.8rem;
	}
	.row {
		display: flex;
		gap: 0.5rem;
	}
	/* A name and its button, on one line. */
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.row .input {
		flex: 1;
		min-width: 0;
	}
	.check {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		font-size: 0.86rem;
	}
	.check input {
		accent-color: var(--accent);
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.chips li {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		max-width: 100%;
		padding: 0.15rem 0.2rem 0.15rem 0.6rem;
		border-radius: 999px;
		background: var(--surface-2);
		font-size: 0.84rem;
		overflow-wrap: anywhere;
	}
	.chips a {
		color: var(--link);
	}
	.chips button {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.6rem;
		height: 1.6rem;
		border: 0;
		border-radius: 999px;
		background: none;
		color: var(--text-muted);
	}
	.chips button:hover {
		background: var(--surface);
		color: var(--text);
	}
	.group > .btn {
		align-self: flex-start;
	}
	.notice {
		margin: 0;
		font-size: 0.86rem;
	}
	@media (max-width: 720px) {
		.sheet {
			width: 100%;
			max-width: 100%;
			margin: auto 0 0;
			border-width: 1px 0 0;
			border-radius: 20px 20px 0 0;
		}
		.body {
			padding: 0.9rem 1rem calc(1rem + env(safe-area-inset-bottom));
		}
	}
	@media (pointer: coarse) {
		.chips button {
			width: 2.25rem;
			height: 2.25rem;
		}
	}
</style>
