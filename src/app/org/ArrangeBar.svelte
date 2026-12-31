<script lang="ts">
	// What a heading's grip brings up: arrows that move it about the outline
	// (or, while it's dragged, the heading under the finger and a line where it
	// would go).
	import { outline, headlineAt, placeOf } from '$lib/org';
	import Icon from '../components/Icon.svelte';
	import { router } from '../router.svelte';
	import { app } from '../state.svelte';
	import { arrange } from './arrange.svelte';

	const held = $derived(arrange.held);
	const file = $derived.by(() => {
		void app.rev;
		return held ? app.vault.file(held.path) : undefined;
	});
	const h = $derived(held && file ? headlineAt(file.source, held.pos, file.index.keywords) : null);
	/** Where it is now: "2 of 5 in Someday". */
	const where = $derived.by(() => {
		if (!held || !file || !h) return '';
		const place = placeOf(file.source, held.pos);
		const all = outline(file.source);
		const parent = all[all.findIndex((o) => o.pos === held.pos)]?.parent ?? null;
		const under =
			parent === null
				? file.index.title
				: headlineAt(file.source, all[parent]!.pos, file.index.keywords)?.title.value;
		return place ? `${place.place} of ${place.of} in ${under ?? 'this note'}` : '';
	});

	// The heading went away, or the reader did.
	$effect(() => {
		if (held && !h) arrange.release();
	});
	let page = '';
	$effect(() => {
		const now = router.route.name + JSON.stringify(router.route);
		if (page && now !== page) arrange.release();
		page = now;
	});

	let bar = $state<HTMLElement>();
	const open = $derived(!!held && !arrange.dragging);
	$effect(() => {
		if (open) bar?.focus({ preventScroll: true });
	});

	function done() {
		const grip = arrange.grip();
		arrange.release();
		grip?.focus({ preventScroll: true });
	}

	const KEYS: Record<string, 'up' | 'down' | 'in' | 'out'> = {
		ArrowUp: 'up',
		ArrowDown: 'down',
		ArrowRight: 'in',
		ArrowLeft: 'out',
	};
	function onkeydown(e: KeyboardEvent) {
		if (!open || e.altKey || e.ctrlKey || e.metaKey) return;
		if ((e.target as Element).closest?.('input, textarea, select, dialog, .cm-editor')) return;
		const way = KEYS[e.key];
		if (way) arrange.go(way);
		else if (e.key === 'Escape') done();
		else return;
		e.preventDefault();
	}

	const BUTTONS = [
		{ way: 'up', icon: 'moveUp', label: 'Move up' },
		{ way: 'down', icon: 'moveDown', label: 'Move down' },
		{ way: 'out', icon: 'levelOut', label: 'Move out a level' },
		{ way: 'in', icon: 'levelIn', label: 'Move in a level' },
	] as const;
	const can = $derived.by(() => {
		void app.rev;
		void held;
		return open ? new Set(BUTTONS.map((b) => b.way).filter((w) => arrange.can(w))) : new Set();
	});
</script>

<svelte:window {onkeydown} />

{#if open && h}
	<div
		class="bar"
		role="toolbar"
		aria-label={`Move “${h.title.value}”`}
		tabindex="-1"
		bind:this={bar}
	>
		<p class="what">
			<strong>{h.title.value}</strong>
			<span role="status">{where}</span>
		</p>
		<div class="buttons">
			{#each BUTTONS as b (b.way)}
				<!-- Not `disabled`: it would lose the keyboard at the last step. -->
				<button
					type="button"
					class="way"
					aria-label={b.label}
					title={b.label}
					aria-disabled={!can.has(b.way)}
					onclick={() => arrange.go(b.way)}><Icon name={b.icon} size={19} /></button
				>
			{/each}
			<button type="button" class="btn primary" onclick={done}>Done</button>
		</div>
	</div>
{/if}

{#if arrange.dragging && h}
	{#if arrange.ghost}
		{@const g = arrange.ghost}
		<div
			class="ghost"
			style:left={`${g.x}px`}
			style:top={`${g.y}px`}
			style:max-width={`${g.width}px`}
		>
			{#if h.keyword}<b>{h.keyword.value}</b>{/if}<span>{h.title.value}</span>
		</div>
	{/if}
	{#if arrange.line}
		{@const l = arrange.line}
		<div
			class="line"
			style:left={`${l.x}px`}
			style:top={`${l.y}px`}
			style:width={`${l.width}px`}
		></div>
	{/if}
{/if}

<style>
	.bar {
		position: fixed;
		right: 0.75rem;
		bottom: calc(var(--nav-h, 0px) + 0.75rem);
		left: 0.75rem;
		z-index: 25;
		display: flex;
		align-items: center;
		gap: 0.5rem 1rem;
		width: fit-content;
		max-width: 40rem;
		margin-inline: auto;
		padding: 0.6rem 0.6rem 0.6rem 1rem;
		border: 1px solid var(--border-strong);
		border-radius: 16px;
		background: var(--surface);
		box-shadow: var(--shadow-lg);
		outline: none;
		animation: rise 0.18s var(--ease);
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(0.75rem);
		}
	}
	.what {
		display: flex;
		flex-direction: column;
		min-width: 0;
		margin: 0;
		font-size: 0.8rem;
	}
	.what > * {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.what strong {
		font-size: 0.92rem;
		font-weight: 650;
	}
	.what span {
		color: var(--text-muted);
	}
	.buttons {
		display: flex;
		flex: none;
		gap: 0.35rem;
	}
	.way {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		border: 1px solid var(--border);
		border-radius: 11px;
		background: var(--surface);
		color: var(--text);
	}
	@media (hover: hover) {
		.way:hover {
			border-color: var(--accent);
			background: var(--accent-softer);
		}
	}
	.way[aria-disabled='true'] {
		border-color: var(--border);
		background: none;
		color: var(--text-faint);
		opacity: 0.45;
		cursor: default;
	}
	.buttons .btn {
		height: 2.75rem;
		margin-left: 0.25rem;
	}
	@media (max-width: 560px) {
		.bar {
			flex-direction: column;
			align-items: stretch;
			width: auto;
			padding: 0.7rem;
		}
		.what {
			padding: 0 0.2rem;
		}
		.way {
			flex: 1;
		}
	}
	.ghost {
		position: fixed;
		z-index: 70;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		width: fit-content;
		height: 2.5rem;
		/* Above the finger, and clear of the line. */
		margin-top: -4.25rem;
		padding: 0 0.9rem;
		border: 1px solid var(--border-strong);
		border-radius: 10px;
		background: var(--surface);
		box-shadow: var(--shadow-lg);
		font-size: 0.95rem;
		font-weight: 620;
		pointer-events: none;
	}
	.ghost span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ghost b {
		color: var(--todo);
		font-size: 0.72rem;
		letter-spacing: 0.04em;
	}
	.line {
		position: fixed;
		z-index: 71;
		height: 3px;
		margin-top: -1.5px;
		border-radius: 999px;
		background: var(--accent);
		pointer-events: none;
	}
	.line::before {
		position: absolute;
		top: -4px;
		left: -4px;
		width: 11px;
		height: 11px;
		border: 3px solid var(--accent);
		border-radius: 50%;
		background: var(--surface);
		content: '';
	}
	@media (prefers-reduced-motion: reduce) {
		.bar {
			animation: none;
		}
	}
</style>
