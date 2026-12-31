<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import {
		addDays,
		archiveLocation,
		formatDuration,
		canSort,
		readRepeater,
		writeRepeater,
		type KeywordConfig,
		type Repeat,
		type OrgTimestamp,
		type PlanningKind,
	} from '$lib/org';
	import { dateField } from '../actions/date-field';
	import Icon from '../components/Icon.svelte';
	import More from '../components/More.svelte';
	import TagField from '../components/TagField.svelte';
	import { href, router } from '../router.svelte';
	import { app } from '../state.svelte';
	import { shortDate } from '../util';
	import SortHeadings from './SortHeadings.svelte';
	import { todayDate } from '../today.svelte';

	let {
		path,
		offset,
		todo,
		priority,
		tags,
		scheduled,
		deadline,
		id,
		keywords,
		nodeAction = true,
		variant = 'inline',
		extra,
		onclose,
	}: {
		path: string;
		offset: number;
		todo: string | null;
		priority: string | null;
		/** The heading's own tags (not inherited ones). */
		tags: string[];
		scheduled: OrgTimestamp | null;
		deadline: OrgTimestamp | null;
		id: string | null;
		keywords: KeywordConfig;
		/** Offer "make it a node" / "open as note". */
		nodeAction?: boolean;
		/** `inline`: a card under the heading; `sheet`: bare, inside the heading sheet. */
		variant?: 'inline' | 'sheet';
		/** What else goes with the less used options. */
		extra?: Snippet;
		onclose: () => void;
	} = $props();

	const PRIORITIES = ['A', 'B', 'C'];
	const uid = $props.id();

	const states = $derived([...keywords.todoKeywords, ...keywords.doneKeywords]);
	const running = $derived(
		app.runningClocks.find((c) => c.path === path && c.heading === offset) ?? null,
	);
	/** A clock running on another heading, which clocking in here will stop. */
	const elsewhere = $derived(
		app.runningClocks.find((c) => !(c.path === path && c.heading === offset)) ?? null,
	);
	const summary = $derived(app.clockSummary(path, offset));
	/** The Effort as written; and whether what was last typed wasn't a duration. */
	const effort = $derived.by(() => {
		void app.rev;
		return app.effortText(path, offset);
	});
	let effortBad = $state(false);
	const habit = $derived.by(() => {
		void app.rev;
		return app.isHabitAt(path, offset);
	});
	const today = $derived(todayDate());

	const sortable = $derived.by(() => {
		void app.rev;
		const file = app.vault.file(path);
		return !!file && canSort(file.source, offset, file.index.keywords);
	});

	/**
	 * What's already set shows with the main things, the rest under More. As it
	 * was when this opened: a row doesn't move as it's filled in.
	 */
	const shown = untrack(() => ({
		repeat: !!(scheduled ?? deadline)?.repeater,
		effort: !!app.effortText(path, offset),
		clock: app.runningClocks.some((c) => c.path === path && c.heading === offset),
	}));
	const hint = $derived(
		[
			!shown.repeat && 'repeat',
			!shown.effort && 'effort',
			!shown.clock && 'clock',
			sortable && 'sort',
			'archive',
			extra && 'properties',
		]
			.filter((x) => !!x)
			.join(', ')
			.replace(/^./, (c) => c.toUpperCase()),
	);

	/** Where Archive sends the tree (org-archive-location). */
	const archiveTo = $derived.by(() => {
		void app.rev;
		const file = app.vault.file(path);
		if (!file) return '';
		const loc = archiveLocation(file.source, offset, path, keywords);
		return `${loc.file ?? path}${loc.heading ? ` › ${loc.heading.replace(/^\*+\s*/, '')}` : ''}`;
	});
	let archiveNote = $state<string | null>(null);

	async function archive() {
		const r = await app.archive(path, offset);
		if ('error' in r) archiveNote = r.error;
		else {
			archiveNote = null;
			onclose();
			app.headingSheet = null;
		}
	}

	/** A new date keeps the time there was. */
	const withTime = (date: string, ts: OrgTimestamp | null) =>
		ts?.time ? `${date}T${ts.time}` : date;
	/** Add, change or (emptied) take off the time of a date. */
	const setTime = (kind: PlanningKind, ts: OrgTimestamp, time: string) =>
		setDate(kind, time ? `${ts.date}T${time}` : ts.date);

	/** One click for the days dates are mostly set to. */
	const quickDays = $derived([
		{ label: 'Today', date: today },
		{ label: 'Tomorrow', date: addDays(today, 1) },
		{
			label: 'Next week',
			date: addDays(today, (8 - new Date(`${today}T12:00`).getDay()) % 7 || 7),
		},
	]);

	const setDate = (kind: PlanningKind, value: string | null) =>
		app.setPlanningDate(path, offset, kind, value);

	/** The repeat, on SCHEDULED (or DEADLINE when that's the only date), as org reads it. */
	const repeat = $derived(readRepeater((scheduled ?? deadline)?.repeater ?? null));
	const UNITS = { h: 'hour', d: 'day', w: 'week', m: 'month', y: 'year' } as const;

	function setRepeat(patch: Partial<Repeat>) {
		const base: Repeat = repeat ?? { mark: '+', n: 1, unit: 'w', habit: '' };
		app.setRepeater(path, offset, writeRepeater({ ...base, ...patch }));
	}

	/** org-roam-extract-subtree: a note of its own, linked from where it was. */
	function extract() {
		const nodeId = app.extractNode(path, offset);
		if (!nodeId) {
			archiveNote = app.follower ? null : 'Couldn’t extract it.';
			return;
		}
		app.headingSheet = null;
		onclose();
		router.go(href.node(nodeId));
	}

	function makeNode() {
		const nodeId = app.makeNode(path, offset);
		if (nodeId) router.go(href.node(nodeId));
	}

	function onkeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			onclose();
		}
	}
</script>

{#snippet days(kind: PlanningKind)}
	{#each quickDays as d (d.label)}
		<button
			type="button"
			class="day"
			aria-label={`${kind === 'DEADLINE' ? 'Deadline' : 'Scheduled'}: ${d.label.toLowerCase()}`}
			title={shortDate(d.date)}
			onclick={() => setDate(kind, d.date)}>{d.label}</button
		>
	{/each}
{/snippet}

{#snippet repeats()}
	<div class="row">
		<label class="label" for={repeat ? `${uid}-every` : `${uid}-repeat`}>Repeat</label>
		<div class="when">
			{#if repeat}
				<span class="every">Every</span>
				<input
					id={`${uid}-every`}
					class="input num"
					type="number"
					min="1"
					max="999"
					inputmode="numeric"
					value={repeat.n}
					aria-label="How many"
					onchange={(e) => setRepeat({ n: Number(e.currentTarget.value) || 1 })}
				/>
				<select
					class="input unit"
					aria-label="Repeat unit"
					value={repeat.unit}
					onchange={(e) => setRepeat({ unit: e.currentTarget.value as Repeat['unit'] })}
				>
					{#each Object.entries(UNITS) as [u, name] (u)}
						<option value={u}>{name}{repeat.n === 1 ? '' : 's'}</option>
					{/each}
				</select>
				<select
					class="input mode"
					aria-label="Next date counts"
					title="+ keeps to its dates; ++ moves to the next date in the future; .+ counts from the day it's done"
					value={repeat.mark}
					onchange={(e) => setRepeat({ mark: e.currentTarget.value as Repeat['mark'] })}
				>
					<option value="+">from its date (+)</option>
					<option value="++">to a future date (++)</option>
					<option value=".+">from when done (.+)</option>
				</select>
				<button
					type="button"
					class="x"
					aria-label="Stop repeating"
					onclick={() => app.setRepeater(path, offset, null)}
					><Icon name="close" size={12} /></button
				>
			{:else}
				<select
					id={`${uid}-repeat`}
					class="input unit"
					value=""
					onchange={(e) => {
						const unit = e.currentTarget.value as Repeat['unit'] | '';
						if (unit) setRepeat({ unit });
					}}
				>
					<option value="">Doesn’t repeat</option>
					<option value="d">Every day</option>
					<option value="w">Every week</option>
					<option value="m">Every month</option>
					<option value="y">Every year</option>
				</select>
				{#if !scheduled && !deadline}<span class="raw">Starts today</span>{/if}
			{/if}
		</div>
	</div>
{/snippet}

{#snippet estimate()}
	<div class="row">
		<label class="label" for={`${uid}-effort`}>Effort</label>
		<div class="when">
			<input
				id={`${uid}-effort`}
				class="input effort"
				value={effort}
				placeholder="1:30, 45m, 2h"
				autocomplete="off"
				spellcheck="false"
				aria-invalid={effortBad}
				aria-describedby={effortBad ? `${uid}-effort-bad` : undefined}
				onchange={(e) => (effortBad = !app.setEffort(path, offset, e.currentTarget.value))}
				onkeydown={(e) => {
					if (e.key === 'Enter') {
						e.preventDefault();
						e.currentTarget.blur();
					}
				}}
			/>
			{#if effortBad}
				<span class="raw bad" id={`${uid}-effort-bad`}>Not a duration: try 1:30, 45m or 2h</span>
			{:else if effort}
				<button
					type="button"
					class="x"
					aria-label="Remove the effort estimate"
					onclick={() => app.setEffort(path, offset, '')}><Icon name="close" size={12} /></button
				>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet clock()}
	<div class="row">
		<span class="label">Clock</span>
		<div class="when clock">
			{#if running}
				<span class="running"
					><Icon name="clock" size={14} />Since {running.start.time}{running.start.date !== today
						? ` (${running.start.date})`
						: ''}</span
				>
				<button type="button" class="btn small primary" onclick={() => app.clockOut(path, offset)}
					>Clock out</button
				>
				<button type="button" class="btn small" onclick={() => app.clockCancel(path, offset)}
					>Cancel</button
				>
			{:else}
				<button type="button" class="btn small" onclick={() => app.clockIn(path, offset)}
					><Icon name="clock" size={14} />Clock in</button
				>
				{#if elsewhere}<span class="raw">Stops and records “{elsewhere.title}”</span>{/if}
			{/if}
			{#if summary.minutes || summary.effort}
				<span class="raw"
					>{summary.minutes ? `${formatDuration(summary.minutes)} clocked` : ''}{summary.minutes &&
					summary.effort
						? ' · '
						: ''}{summary.effort ? `effort ${formatDuration(summary.effort)}` : ''}</span
				>
			{/if}
		</div>
	</div>
{/snippet}

<div
	class="actions"
	class:sheet={variant === 'sheet'}
	role="group"
	aria-label="Heading properties"
	tabindex="-1"
	{onkeydown}
>
	<div class="row">
		<span class="label" id={`${uid}-state`}>State</span>
		<div class="seg" role="radiogroup" aria-labelledby={`${uid}-state`}>
			<button
				type="button"
				role="radio"
				aria-checked={!todo}
				onclick={() => app.setTodo(path, offset, null)}>None</button
			>
			{#each states as kw (kw)}
				<button
					type="button"
					role="radio"
					class:done={keywords.doneKeywords.includes(kw)}
					aria-checked={todo === kw}
					onclick={() => app.setTodo(path, offset, kw)}>{kw}</button
				>
			{/each}
		</div>
	</div>

	<div class="row">
		<span class="label" id={`${uid}-prio`}>Priority</span>
		<div class="seg" role="radiogroup" aria-labelledby={`${uid}-prio`}>
			<button
				type="button"
				role="radio"
				aria-checked={!priority}
				onclick={() => app.setPriority(path, offset, null)}>None</button
			>
			{#each PRIORITIES as p (p)}
				<button
					type="button"
					role="radio"
					aria-checked={priority === p}
					onclick={() => app.setPriority(path, offset, p)}>{p}</button
				>
			{/each}
		</div>
	</div>

	<div class="row">
		<label class="label" for={`${uid}-tag`}>Tags</label>
		<TagField id={`${uid}-tag`} {tags} onchange={(next) => app.setTags(path, offset, next)} />
	</div>

	<div class="row">
		<label class="label" for={`${uid}-sched`}>Scheduled</label>
		<div class="when">
			<input
				id={`${uid}-sched`}
				class="input date"
				type="date"
				value={scheduled?.date ?? ''}
				use:dateField={{
					value: scheduled?.date ?? '',
					commit: (value) => setDate('SCHEDULED', withTime(value, scheduled)),
				}}
			/>
			{#if scheduled}
				<input
					class="input time"
					type="time"
					aria-label="Scheduled time"
					value={scheduled.time ?? ''}
					onchange={(e) => setTime('SCHEDULED', scheduled, e.currentTarget.value)}
				/>
				<button
					type="button"
					class="x"
					aria-label="Remove scheduled date"
					onclick={() => setDate('SCHEDULED', null)}><Icon name="close" size={12} /></button
				>
				<span class="raw">{scheduled.raw}</span>
			{:else}{@render days('SCHEDULED')}{/if}
		</div>
	</div>

	<div class="row">
		<label class="label" for={`${uid}-dead`}>Deadline</label>
		<div class="when">
			<input
				id={`${uid}-dead`}
				class="input date"
				type="date"
				value={deadline?.date ?? ''}
				use:dateField={{
					value: deadline?.date ?? '',
					commit: (value) => setDate('DEADLINE', withTime(value, deadline)),
				}}
			/>
			{#if deadline}
				<input
					class="input time"
					type="time"
					aria-label="Deadline time"
					value={deadline.time ?? ''}
					onchange={(e) => setTime('DEADLINE', deadline, e.currentTarget.value)}
				/>
				<button
					type="button"
					class="x"
					aria-label="Remove deadline"
					onclick={() => setDate('DEADLINE', null)}><Icon name="close" size={12} /></button
				>
				<span class="raw">{deadline.raw}</span>
			{:else}{@render days('DEADLINE')}{/if}
		</div>
	</div>

	{#if shown.repeat}{@render repeats()}{/if}
	{#if shown.effort}{@render estimate()}{/if}
	{#if shown.clock}{@render clock()}{/if}

	<More {hint}>
		{#if !shown.repeat}{@render repeats()}{/if}
		{#if !shown.effort}{@render estimate()}{/if}
		{#if !shown.clock}{@render clock()}{/if}
		{#if sortable}
			<div class="row">
				<span class="label">Under it</span>
				<div class="when"><SortHeadings {path} parent={offset} label="Sort headings" /></div>
			</div>
		{/if}

		<div class="row move">
			{#if todo}
				<button
					type="button"
					class="btn small"
					aria-pressed={habit}
					title={habit
						? 'Stop tracking it as a habit (the schedule stays)'
						: 'Track it as a habit: a repeating schedule and a consistency graph'}
					onclick={() => app.setHabit(path, offset, !habit)}
					><Icon name="check" size={14} />{habit ? 'Not a habit' : 'Turn into habit'}</button
				>
			{/if}
			<button
				type="button"
				class="btn small"
				onclick={() => {
					app.refileSheet = { path, pos: offset };
					if (variant === 'inline') onclose();
				}}><Icon name="arrowRight" size={14} />Refile…</button
			>
			<button type="button" class="btn small" onclick={archive} title={`Move to ${archiveTo}`}
				><Icon name="inbox" size={14} />Archive</button
			>
			<button
				type="button"
				class="btn small"
				title="Move it and everything under it into a note of its own, linked from here"
				onclick={extract}><Icon name="file" size={14} />Extract to note</button
			>
			{#if variant === 'inline'}
				<button
					type="button"
					class="btn small"
					title="Delete it and everything under it (you can undo)"
					onclick={() => {
						onclose();
						app.deleteHeading(path, offset);
					}}><Icon name="trash" size={14} />Delete</button
				>
			{/if}
			{#if !id}
				<button
					type="button"
					class="btn small"
					title="Give it an ID, so org-roam treats it as a note of its own"
					onclick={makeNode}><Icon name="plus" size={14} />Make it a node</button
				>
			{/if}
			{#if archiveNote}<span class="raw" role="status">{archiveNote}</span>{/if}
		</div>
		{@render extra?.()}
	</More>

	{#if variant === 'inline'}
		<div class="row foot">
			{#if id && nodeAction}
				<a class="btn small" href={href.node(id)}
					><Icon name="arrowRight" size={14} />Open as note</a
				>
			{/if}
			<button type="button" class="btn small" onclick={onclose}>Done</button>
		</div>
	{/if}
</div>

<style>
	.day {
		min-height: 1.9rem;
		padding: 0 0.7rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--surface);
		color: var(--text-2);
		font-size: 0.8rem;
		font-weight: 550;
		white-space: nowrap;
	}
	.day:hover {
		border-color: var(--accent);
		color: var(--accent);
	}
	@media (max-width: 720px) {
		.day {
			display: none;
		}
	}
	.clock {
		flex-wrap: wrap;
		gap: 0.4rem;
		align-items: center;
	}
	.running {
		display: inline-flex;
		align-items: center;
		gap: 0.3rem;
		color: var(--todo);
		font-size: 0.85rem;
		font-weight: 600;
	}
	.actions {
		display: flex;
		flex-direction: column;
		gap: 0.55rem;
		margin: 0.4rem 0 0.9rem;
		padding: 0.85rem 1rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow-sm);
		font-family: var(--font-ui);
		font-size: 0.82rem;
		animation: open 0.16s var(--ease);
	}
	.actions.sheet {
		margin: 0;
		padding: 0;
		border: 0;
		box-shadow: none;
		font-size: 0.88rem;
		animation: none;
	}
	@keyframes open {
		from {
			opacity: 0;
			transform: translateY(-4px);
		}
	}
	.row {
		display: grid;
		grid-template-columns: 5.5rem minmax(0, 1fr);
		align-items: center;
		gap: 0.75rem;
	}
	.label {
		color: var(--text-muted);
		font-size: 0.74rem;
		font-weight: 650;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
	.seg {
		display: flex;
		flex-wrap: wrap;
		gap: 0.3rem;
	}
	.seg button {
		height: 1.75rem;
		padding: 0 0.65rem;
		border: 1px solid var(--border);
		border-radius: 7px;
		background: var(--surface);
		color: var(--text-2);
		font-size: 0.74rem;
		font-weight: 650;
		letter-spacing: 0.03em;
	}
	@media (hover: hover) {
		.seg button:hover {
			border-color: var(--accent);
		}
	}
	.seg button[aria-checked='true'] {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.seg button.done[aria-checked='true'] {
		border-color: var(--done);
		background: var(--done);
	}
	.when {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}
	.date {
		width: auto;
		height: 2rem;
		font-size: 0.82rem;
	}
	.time {
		width: auto;
		min-width: 6.5rem;
		height: 2rem;
		padding-inline: 0.7rem;
		font-size: 0.82rem;
	}
	.every {
		color: var(--text-2);
	}
	.num {
		width: 4.2rem;
		height: 2rem;
		font-size: 0.82rem;
	}
	.unit,
	.mode {
		width: auto;
		height: 2rem;
		font-size: 0.82rem;
	}
	.effort {
		width: 9.5rem;
		height: 2rem;
		font-family: var(--font-mono);
		font-size: 0.82rem;
	}
	.effort[aria-invalid='true'] {
		border-color: var(--danger);
	}
	.raw.bad {
		color: var(--danger);
		font-family: inherit;
	}
	.raw {
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.74rem;
	}
	.x {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
	}
	.x:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	/* Buttons, no label: they wrap as a group, each at its own width. */
	.row.move {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.move .btn {
		white-space: nowrap;
	}
	.foot {
		display: flex;
		justify-content: flex-end;
		gap: 0.4rem;
		padding-top: 0.2rem;
	}
	/* Touch screens: room for a finger. */
	@media (pointer: coarse) {
		.seg button {
			min-width: 2.75rem;
			height: 2.4rem;
			border-radius: 9px;
			font-size: 0.78rem;
		}
		.date,
		.time,
		.num,
		.unit,
		.mode,
		.effort {
			height: 2.4rem;
		}
		.x {
			width: 2.2rem;
			height: 2.2rem;
		}
		.move .btn,
		.clock .btn {
			height: 2.4rem;
		}
	}
	@media (max-width: 520px) {
		.row {
			grid-template-columns: 5rem minmax(0, 1fr);
			gap: 0.5rem;
		}
		.label {
			font-size: 0.68rem;
		}
		/* A date, its time and × share one row, under their label: beside it
		   they'd be squeezed. */
		.row:has(> .when > .time) {
			grid-template-columns: minmax(0, 1fr);
			gap: 0.3rem;
		}
		.when .date,
		.when .time {
			flex: 1 0 auto;
			height: 2.75rem;
			padding-inline: 0.85rem;
		}
		/* The date and time fields say it already. */
		.when:has(> .date) .raw {
			display: none;
		}
	}
	/* Large text: labels go above. */
	@media (max-width: 20em) {
		.row {
			grid-template-columns: minmax(0, 1fr);
			gap: 0.3rem;
		}
	}
</style>
