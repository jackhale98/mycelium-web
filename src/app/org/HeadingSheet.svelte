<script lang="ts">
	import { autogrow } from '../actions/autogrow';
	import { closeOnBackdrop } from '../actions/close-on-backdrop';
	import { composing } from '../actions/keys';
	import { letPageMove } from '../actions/scroll-lock';
	import { sheetGestures } from '../actions/sheet-gestures';
	import { fitKeyboard } from '../actions/fit-keyboard';
	import Icon from '../components/Icon.svelte';
	import TabRefused from '../components/TabRefused.svelte';
	import { router } from '../router.svelte';
	import { app } from '../state.svelte';
	import EntryNotes from './EntryNotes.svelte';
	import HeadingActions from './HeadingActions.svelte';
	import PropertiesEditor from '../components/PropertiesEditor.svelte';

	let dialog: HTMLDialogElement | undefined = $state();
	let title = $state('');

	const target = $derived(app.headingSheet);
	const h = $derived(target ? app.heading(target.path, target.pos) : null);
	const fileTitle = $derived(
		target ? (app.vault.file(target.path)?.index.title ?? target.path) : '',
	);

	$effect(() => {
		if (!dialog) return;
		if (target && !dialog.open) {
			title = h?.title ?? '';
			dialog.showModal();
		} else if (!target && dialog.open) dialog.close();
	});

	// The heading went away (deleted, or the file changed under it): close.
	$effect(() => {
		if (target && !h) app.headingSheet = null;
	});

	function close() {
		app.headingSheet = null;
	}

	/** A heading is one line, however its text was pasted. */
	const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, ' ').trim();

	/** Save the title if it was changed; false if it couldn't be. */
	function saveTitle(): boolean {
		if (!target || !h || oneLine(title) === h.title.trim()) return true;
		return app.setTitle(target.path, target.pos, oneLine(title));
	}

	function openEditor() {
		if (!target || !saveTitle()) return;
		const to = app.editHeading(target.path, target.pos);
		letPageMove();
		close();
		router.go(to);
	}

	function remove() {
		if (!target) return;
		const { path, pos } = target;
		close();
		app.deleteHeading(path, pos);
	}

	/** Go to the heading where it is (its file, scrolled to it), reading. */
	function goTo() {
		if (!target || !saveTitle()) return;
		const to = app.headingHref(target.path, target.pos);
		letPageMove();
		close();
		app.editing = false;
		router.go(to);
	}
</script>

<dialog
	use:sheetGestures
	use:closeOnBackdrop={close}
	use:fitKeyboard
	bind:this={dialog}
	class="sheet"
	aria-labelledby="hs-title"
	onclose={() => {
		app.headingSheet = null;
	}}
>
	{#if target && h}
		<div class="body">
			<div class="grip" aria-hidden="true"></div>
			<header>
				<p class="where" id="hs-title">
					<Icon name="file" size={13} />{fileTitle}{h.level > 1 ? ` · level ${h.level}` : ''}
				</p>
				<button type="button" class="x" aria-label="Close" onclick={close}
					><Icon name="close" size={16} /></button
				>
			</header>
			<form
				class="title"
				onsubmit={(e) => {
					e.preventDefault();
					saveTitle();
				}}
			>
				<label class="sr-only" for="hs-heading">Heading</label>
				<!-- As tall as the title is long: all of it shows. Enter saves it. -->
				<textarea
					id="hs-heading"
					class="title-input"
					rows="1"
					enterkeyhint="done"
					bind:value={title}
					use:autogrow={title}
					onblur={saveTitle}
					onkeydown={(e) => {
						if (e.key !== 'Enter' || composing(e)) return;
						e.preventDefault();
						e.currentTarget.blur();
					}}
					autocomplete="off"></textarea>
			</form>
			{#key target}
				<EntryNotes
					path={target.path}
					pos={target.pos}
					start={target.notes ?? false}
					onfollow={close}
				/>
			{/key}
			<HeadingActions
				path={target.path}
				offset={target.pos}
				todo={h.todo}
				priority={h.priority}
				tags={h.tags}
				scheduled={h.scheduled}
				deadline={h.deadline}
				id={h.id}
				keywords={h.keywords}
				nodeAction={false}
				variant="sheet"
				onclose={close}
			>
				{#snippet extra()}
					<section class="props-group" aria-labelledby="hs-props">
						<h3 id="hs-props">Properties</h3>
						<PropertiesEditor path={target.path} owner={target.pos} elsewhere={['EFFORT']} />
					</section>
				{/snippet}
			</HeadingActions>
			<TabRefused />
			<footer>
				<button
					type="button"
					class="btn icon-only delete"
					aria-label={h.todo ? 'Delete task' : 'Delete heading'}
					title="Delete it and everything under it (you can undo)"
					onclick={remove}><Icon name="trash" size={16} /></button
				>
				<button type="button" class="btn" onclick={goTo}
					><Icon name="arrowRight" size={15} />{h.todo ? 'Go to task' : 'Go to heading'}</button
				>
				<button type="button" class="btn" onclick={openEditor}
					><Icon name="edit" size={15} />Edit in source</button
				>
				<button type="button" class="btn primary" onclick={close}>Done</button>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.props-group {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		margin-top: 0.3rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--border);
	}
	h3 {
		margin: 0;
		font-size: 0.85rem;
		font-weight: 650;
	}
	.sheet {
		width: min(34rem, calc(100vw - 2rem));
		max-height: min(85dvh, 44rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 18px;
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow-lg);
		overscroll-behavior: contain;
	}
	.sheet::backdrop {
		background: rgb(20 18 12 / 0.4);
		backdrop-filter: blur(3px);
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		padding: 1rem 1.25rem 1.25rem;
	}
	.grip {
		display: none;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.where {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		margin: 0;
		color: var(--text-muted);
		font-size: 0.8rem;
		font-weight: 550;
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
	.x:hover {
		background: var(--surface-2);
	}
	.title-input {
		width: 100%;
		padding: 0.3rem 0.1rem;
		border: 0;
		border-bottom: 1.5px solid var(--border);
		background: none;
		color: var(--text);
		font-family: var(--font-read);
		font-size: 1.4rem;
		font-weight: 600;
		line-height: 1.3;
		resize: none;
		overflow: hidden;
	}
	.title-input:focus {
		border-color: var(--accent);
		outline: none;
	}
	/* Always in reach, however long the sheet is. */
	.delete {
		margin-right: auto;
		color: var(--danger);
	}
	footer {
		position: sticky;
		bottom: 0;
		z-index: 1;
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 0.5rem;
		margin: 0 -1.25rem -1.25rem;
		padding: 0.75rem 1.25rem 1rem;
		border-top: 1px solid var(--border);
		background: var(--surface);
	}
	/* Phones: a bottom sheet. */
	@media (max-width: 720px) {
		.sheet {
			width: 100%;
			max-width: 100%;
			/* --kb and --vvh come from fitKeyboard: stay above the on-screen keyboard. */
			max-height: min(88dvh, calc(var(--vvh, 100dvh) - 0.75rem));
			margin: auto 0 var(--kb, 0px);
			border-width: 1px 0 0;
			border-radius: 20px 20px 0 0;
		}
		.body {
			padding: 0.5rem 1rem calc(1rem + env(safe-area-inset-bottom));
		}
		.grip {
			display: block;
			width: 2.5rem;
			height: 4px;
			margin: 0.2rem auto 0;
			border-radius: 999px;
			background: var(--border-strong);
		}
		footer {
			justify-content: stretch;
			gap: 0.4rem;
			margin: 0 -1rem calc(-1rem - env(safe-area-inset-bottom));
			padding: 0.6rem 1rem calc(0.6rem + env(safe-area-inset-bottom));
		}
		/* All three on one row. */
		footer .btn:not(.delete) :global(svg) {
			display: none;
		}
		footer .delete {
			flex: none;
			width: 2.75rem;
			height: 2.75rem;
		}
		footer .btn:not(.delete) {
			flex: 1 1 auto;
			gap: 0.3rem;
			height: 2.75rem;
			padding: 0 0.5rem;
			font-size: 0.85rem;
		}
		.title-input {
			font-size: 1.25rem !important;
		}
	}
</style>
