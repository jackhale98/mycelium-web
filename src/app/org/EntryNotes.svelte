<script lang="ts">
	// What's written under a heading, in its sheet: read it with its checkboxes
	// and links working, or type in it. Typing saves as it goes, like the
	// source editor, as the smallest change to the file.
	import type { OrgNode, Section } from 'uniorg';
	import { tick, untrack } from 'svelte';
	import { endOf, entryTextSpan, startOf } from '$lib/org';
	import { autogrow } from '../actions/autogrow';
	import { keepBoth, keepDraft } from '../drafts';
	import Icon from '../components/Icon.svelte';
	import { app } from '../state.svelte';
	import Blocks from './OrgBlocks.svelte';
	import { enterInList, toggleItem, type TextEdit } from './list-typing';

	let {
		path: atPath,
		pos: atPos,
		start = false,
		onfollow,
	}: {
		path: string;
		pos: number;
		/** Open with the cursor in the text. */
		start?: boolean;
		/** A link in the text was followed. */
		onfollow: () => void;
	} = $props();

	// The heading it was opened for: what's typed is saved there even as the sheet closes.
	const { path, pos } = untrack(() => ({ path: atPath, pos: atPos }));
	const uid = $props.id();
	const stored = $derived(app.entryText(path, pos) ?? '');
	let area: HTMLTextAreaElement | undefined = $state();
	let text = $state('');
	let editing = $state(false);
	/** The text as last read from or written to the file: what's typed is an edit of this. */
	let base = '';
	/** Typed, and not saved yet. */
	let dirty = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	/** The text's own blocks, from the file's tree. */
	const nodes = $derived.by((): OrgNode[] => {
		void app.rev;
		const file = app.vault.file(path);
		const span =
			file && entryTextSpan(file.source, pos, file.index.keywords, app.logSettings.logIntoDrawer);
		const tree = span && app.tree(path);
		if (!tree) return [];
		const find = (list: readonly OrgNode[]): Section | null => {
			for (const n of list) {
				if (n.type !== 'section') continue;
				const h = n.children.find((c) => c.type === 'headline');
				if (h && startOf(h) === pos) return n;
				const inner = find(n.children as OrgNode[]);
				if (inner) return inner;
			}
			return null;
		};
		return ((find(tree.children as OrgNode[])?.children ?? []) as OrgNode[]).filter(
			(n) => n.type !== 'headline' && n.type !== 'section' && endOf(n) > span.from,
		);
	});

	function save(): boolean {
		if (timer) clearTimeout(timer);
		timer = null;
		if (!dirty) return true;
		const now = app.entryText(path, pos);
		if (now === null) return false;
		// Changed elsewhere meanwhile (a sync): both are kept.
		const next =
			now === base ? text : keepBoth(`${base}\n`, `${text}\n`, `${now}\n`).replace(/\n$/, '');
		if (!app.setEntryText(path, pos, next)) return false;
		dirty = false;
		base = app.entryText(path, pos) ?? '';
		return true;
	}

	$effect(() => keepDraft(() => void save()));
	$effect(() => () => void save());

	async function edit() {
		if (!editing) {
			base = text = stored;
			dirty = false;
			editing = true;
			await tick();
		}
		area?.focus({ preventScroll: true });
		area?.setSelectionRange(text.length, text.length);
	}
	$effect(() => {
		if (start) void edit();
	});
	// Changed elsewhere (a sync) with nothing typed here: show it.
	$effect(() => {
		if (editing && !dirty && stored !== base) base = text = stored;
	});

	function apply(e: TextEdit) {
		if (!area) return;
		area.setRangeText(e.insert, e.from, e.to);
		area.setSelectionRange(e.at, e.at);
		area.dispatchEvent(new Event('input', { bubbles: true }));
	}
	function onbeforeinput(e: InputEvent) {
		if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
		if (!area || area.selectionStart !== area.selectionEnd) return;
		const next = enterInList(area.value, area.selectionStart);
		if (!next) return;
		e.preventDefault();
		apply(next);
	}
	function item(checkbox: boolean) {
		if (!area) return;
		apply(toggleItem(area.value, area.selectionStart, checkbox));
		area.focus();
	}
</script>

<section class="notes" aria-labelledby={`${uid}-h`}>
	<div class="head">
		<h3 id={`${uid}-h`}>Notes</h3>
		{#if editing}
			<div class="tools" role="toolbar" aria-label="Lists">
				<button
					type="button"
					class="tool"
					aria-label="Checklist"
					title="Checklist"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => item(true)}><Icon name="checkSquare" size={17} /></button
				>
				<button
					type="button"
					class="tool"
					aria-label="Bulleted list"
					title="Bulleted list"
					onmousedown={(e) => e.preventDefault()}
					onclick={() => item(false)}><Icon name="list" size={17} /></button
				>
			</div>
		{:else if stored}
			<button type="button" class="btn small" onclick={edit}
				><Icon name="edit" size={14} />Edit notes</button
			>
		{/if}
	</div>
	{#if editing}
		<textarea
			bind:this={area}
			class="text"
			aria-labelledby={`${uid}-h`}
			rows="2"
			placeholder="Details, a checklist, a link…"
			autocapitalize="sentences"
			spellcheck="true"
			bind:value={text}
			use:autogrow={text}
			{onbeforeinput}
			oninput={() => {
				dirty = true;
				if (timer) clearTimeout(timer);
				timer = setTimeout(save, 600);
			}}
			onblur={save}></textarea>
	{:else if stored}
		<!-- Following a link in the text leaves the sheet. -->
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
		<div
			class="prose read"
			onclick={(e) => {
				const link = (e.target as Element).closest('a[href]');
				if (link && !link.hasAttribute('target')) onfollow();
			}}
		>
			<Blocks {nodes} ctx={{ path, levelOffset: 1, interactive: true }} />
		</div>
	{:else}
		<button type="button" class="add" onclick={edit}
			><Icon name="plus" size={16} />Add a note…</button
		>
	{/if}
</section>

<style>
	.notes {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		min-height: 2.25rem;
	}
	h3 {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.74rem;
		font-weight: 650;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
	.tools {
		display: flex;
		gap: 0.15rem;
	}
	.tool {
		display: grid;
		place-items: center;
		width: 2.5rem;
		height: 2.25rem;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--text-2);
	}
	.tool:hover {
		background: var(--surface-2);
	}
	.text {
		width: 100%;
		min-height: 4.5rem;
		padding: 0.6rem 0.75rem;
		border: 1px solid var(--border-strong);
		border-radius: 12px;
		background: var(--bg);
		color: var(--text);
		font-family: var(--font-read);
		font-size: 1.05rem;
		line-height: 1.55;
		resize: none;
	}
	.text:focus {
		border-color: var(--accent);
		outline: none;
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 18%, transparent);
	}
	.read {
		max-height: 16rem;
		padding: 0.6rem 0.75rem;
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--bg);
		font-size: 1.02rem;
		line-height: 1.55;
	}
	.read :global(> :first-child) {
		margin-top: 0;
	}
	.read :global(> :last-child) {
		margin-bottom: 0;
	}
	.add {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		min-height: 2.75rem;
		padding: 0 0.75rem;
		border: 1px dashed var(--border-strong);
		border-radius: 12px;
		background: none;
		color: var(--text-muted);
		font-size: 0.95rem;
		text-align: left;
	}
	.add:hover {
		border-color: var(--accent);
		color: var(--accent);
	}
</style>
