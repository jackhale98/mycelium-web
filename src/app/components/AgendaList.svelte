<script lang="ts">
	import type { AgendaItem } from '$lib/vault/vault';
	import DateChip from '../org/DateChip.svelte';
	import HabitGraph from '../org/HabitGraph.svelte';
	import TodoChip from '../org/TodoChip.svelte';
	import {
		agendaStamp,
		appointmentOn,
		timedStamp,
		type AgendaStamp,
		type AppointmentDay,
	} from '../agenda';
	import { href } from '../router.svelte';
	import { app, localNow } from '../state.svelte';
	import {
		addDays,
		checklistOf,
		habitGraph,
		parseHabit,
		timestampDates,
		type OrgTimestamp,
	} from '$lib/org';
	import { keywordTone, shortDate } from '../util';
	import Icon from './Icon.svelte';
	import { swipeFor } from '../swipe';
	import SwipeRow from './SwipeRow.svelte';

	let {
		items,
		today,
		empty = 'Nothing here.',
		onTop,
		grid = false,
		date = today,
	}: {
		items: AgendaItem[];
		today: string;
		empty?: string;
		/** Offer "only items under this top-level heading" (org's `^` filter). */
		onTop?: (item: AgendaItem) => void;
		/** Today's time grid (org-agenda-time-grid): grid lines and the current time among timed items. */
		grid?: boolean;
		/** The day this list is for (today unless given): which of an item's two dates it shows. */
		date?: string;
	} = $props();

	/** org-agenda-time-grid's default times: 08:00 to 20:00, every two hours. */
	const GRID_TIMES = ['08:00', '10:00', '12:00', '14:00', '16:00', '18:00', '20:00'];

	/** An item's appointment (a time in its text) on the day shown, or in the week after today. */
	const appointment = (item: AgendaItem) =>
		appointmentOn(app.vault, item, date, date === today ? addDays(today, 7) : date, today);
	/** The time an item has today: a SCHEDULED or DEADLINE stamp's, or an appointment's. */
	const timeToday = (item: AgendaItem) =>
		timedStamp(item, today)?.time ??
		appointmentOn(app.vault, item, today, today, today)?.time ??
		null;
	/** The appointment to show: when it's what puts the item here (no date of its own does). */
	function shownAppointment(item: AgendaItem, stamp: AgendaStamp | null) {
		if (stamp && (stamp.ts.date <= date || timestampDates(stamp.ts, date, date).length))
			return null;
		return appointment(item);
	}
	/**
	 * A later repeat of a task whose turn comes first: marking it done would
	 * tick off that earlier one, so there's no circle to tap here.
	 */
	const repeatAhead = (stamp: AgendaStamp | null) =>
		!!stamp?.ts.repeater && date > today && stamp.ts.date !== date;

	const range = (t: { time: string | null; endTime: string | null }) =>
		t.time ? (t.endTime ? `${t.time}–${t.endTime}` : t.time) : null;

	/** Whether a date falls on the day shown (a repeat does too). */
	const isOn = (ts: OrgTimestamp) =>
		ts.date === date || (date > today && timestampDates(ts, date, date).length > 0);

	/**
	 * Why it's here, as org's agenda puts it: the time on the day shown, then
	 * `Scheduled`, `Deadline`, `Sched. 2x`, `In 3 d.` or `2 d. ago`. A task
	 * scheduled for a day to come (org has no list of those) has its date.
	 */
	function when({ kind, ts }: AgendaStamp): string {
		const due = kind === 'DEADLINE';
		const time = range(ts);
		if (isOn(ts)) {
			if (due) return time ? `${time} Deadline` : 'Deadline';
			return time ?? 'Scheduled';
		}
		const days = Math.round((Date.parse(ts.date) - Date.parse(today)) / 86_400_000);
		if (days < 0) return due ? `${-days} d. ago` : `Sched. ${-days}x`;
		if (due) return `In ${days} d.`;
		return [days === 1 ? 'Tomorrow' : shortDate(ts.date), time].filter(Boolean).join(' ');
	}
	/** org's `Scheduled:` after a time. */
	const noteOf = ({ kind, ts }: AgendaStamp) =>
		kind === 'SCHEDULED' && ts.time && isOn(ts) ? 'Scheduled' : undefined;
	/** The same for an appointment, which org's agenda shows with its time alone. */
	function whenAt(appt: AppointmentDay): string {
		const day =
			appt.date === date
				? null
				: appt.date === addDays(today, 1)
					? 'Tomorrow'
					: shortDate(appt.date);
		return [day, range(appt)].filter(Boolean).join(' ');
	}
	/**
	 * org's category. A file without one of its own goes by its name, which for
	 * org-roam's is a timestamp and a slug: its title says the same readably.
	 */
	const categoryOf = (item: AgendaItem) =>
		item.category ===
		item.file
			.split('/')
			.pop()!
			.replace(/\.org$/, '')
			? (app.vault.fileNode(item.file)?.title ?? item.category)
			: item.category;
	/** Its tags, without the ones every heading of its file has. */
	const tagsOf = (item: AgendaItem) =>
		item.tags.filter((t) => item.id || !item.node?.tags.includes(t));

	type Row =
		| { kind: 'grid' | 'now'; time: string; key: string }
		| { kind: 'item'; item: AgendaItem; key: string };

	let clock = $state(localNow().time);
	$effect(() => {
		if (!grid) return;
		const timer = setInterval(() => (clock = localNow().time), 60_000);
		return () => clearInterval(timer);
	});

	/**
	 * Timed items in time order with the grid and a "now" line between them
	 * (only when something has a time: `require-timed`), then the rest.
	 */
	const rows = $derived.by((): Row[] => {
		const plain = (item: AgendaItem): Row => ({
			kind: 'item',
			item,
			key: `${item.file}:${item.pos}`,
		});
		if (!grid) return items.map(plain);
		const timed = items.filter((i) => timeToday(i));
		if (!timed.length) return items.map(plain);
		const order = { grid: 0, item: 1, now: 2 } as const;
		const line: Row[] = [
			...GRID_TIMES.map((time): Row => ({ kind: 'grid', time, key: `grid:${time}` })),
			...timed.map(plain),
			{ kind: 'now', time: clock, key: 'now' },
		];
		const at = (r: Row) => (r.kind === 'item' ? timeToday(r.item)! : r.time).padStart(5, '0');
		line.sort((a, b) => at(a).localeCompare(at(b)) || order[a.kind] - order[b.kind]);
		return [...line, ...items.filter((i) => !timeToday(i)).map(plain)];
	});

	/** A habit's consistency graph (org-habit), or `null` for other items. */
	function habitCells(item: AgendaItem) {
		void app.rev;
		const file = app.vault.file(item.file);
		if (!file || !item.scheduled?.repeater) return null;
		const h = parseHabit(file.source, item.pos, file.index.keywords);
		return h ? habitGraph(h, today) : null;
	}

	const keywordsFor = (file: string) => app.vault.file(file)?.index.keywords ?? app.vault.keywords;

	/** Whether anything's written under it, and how far its checklist is. */
	function notesOf(item: AgendaItem) {
		const text = app.entryText(item.file, item.pos);
		return text ? { checklist: checklistOf(text) } : null;
	}

	const edit = (item: AgendaItem) => (app.headingSheet = { path: item.file, pos: item.pos });

	// Touch: a long press on a row opens the heading sheet.
	let press: ReturnType<typeof setTimeout> | null = null;
	let pressed = false;
	function startPress(e: PointerEvent, item: AgendaItem) {
		if (e.pointerType !== 'touch') return;
		pressed = false;
		press = setTimeout(() => {
			pressed = true;
			navigator.vibrate?.(10);
			edit(item);
		}, 500);
	}
	function endPress() {
		if (press) clearTimeout(press);
		press = null;
	}

	/**
	 * Where the heading is in its file, as an org line-number search (`::42`),
	 * so a note opens scrolled to the entry rather than at its top.
	 */
	function lineAt(item: { file: string; pos: number }): string | null {
		const source = app.vault.file(item.file)?.source;
		if (!source) return null;
		let line = 1;
		for (let i = source.indexOf('\n'); i !== -1 && i < item.pos; i = source.indexOf('\n', i + 1))
			line += 1;
		return String(line);
	}
</script>

{#snippet itemRow(item: AgendaItem)}
	{@const stamp = agendaStamp(item, today, date)}
	{@const due = stamp?.ts}
	{@const done = app.vault.isDone(item.todo, item.file)}
	{@const overdue = !!due && due.date < today && !done}
	{@const swipe = swipeFor(item.file, item.pos, item.todo)}
	{@const notes = notesOf(item)}
	{@const appt = shownAppointment(item, stamp)}
	<li class="row">
		<SwipeRow main={swipe.main} actions={swipe.actions}>
			<!-- A long press is a touch shortcut for the row's Edit button. -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="item"
				class:done
				onpointerdown={(e) => startPress(e, item)}
				onpointerup={endPress}
				onpointercancel={endPress}
				onpointermove={endPress}
				onclickcapture={(e) => {
					// The long press already opened the sheet; don't also follow the link.
					if (pressed) {
						e.preventDefault();
						e.stopPropagation();
						pressed = false;
					}
				}}
			>
				{#if item.todo && !repeatAhead(stamp)}
					<button
						type="button"
						class={`tick ${keywordTone(item.todo, keywordsFor(item.file), app.keywordTones)}`}
						role="checkbox"
						aria-checked={done}
						aria-label={`Complete “${item.title}”`}
						title={done ? 'Reopen' : 'Mark it done'}
						onclick={() =>
							done ? app.reopenTask(item.file, item.pos) : app.completeTask(item.file, item.pos)}
						><span class="ring"><Icon name="check" size={13} /></span></button
					>
				{:else}
					<span class="tick plain" aria-hidden="true"
						><Icon name={item.todo ? 'repeat' : 'calendar'} size={16} /></span
					>
				{/if}
				<!-- In org's order: TODO [#A] the heading. -->
				<div class="main">
					{#if item.todo}
						<span class="state"
							><TodoChip
								keyword={item.todo}
								config={keywordsFor(item.file)}
								onchange={(next) => app.setTodo(item.file, item.pos, next)}
							/></span
						>
					{/if}
					{#if item.priority}<span class="prio {item.priority.toLowerCase()}"
							>[#{item.priority}]</span
						>{/if}
					<a
						class="title"
						href={item.id
							? href.node(item.id)
							: item.node?.id
								? href.node(item.node.id, lineAt(item))
								: href.file(item.file, lineAt(item))}>{item.title}</a
					>
					{#if notes}
						<span
							class="has-notes"
							class:complete={notes.checklist && notes.checklist.done === notes.checklist.total}
							>{#if notes.checklist}<Icon name="checkSquare" size={13} /><span class="sr-only"
									>Checklist:
								</span>{notes.checklist.done}/{notes.checklist.total}{:else}<Icon
									name="notes"
									size={13}
									label="Has notes"
								/>{/if}</span
						>
					{/if}
				</div>
				<div class="meta">
					<span class="when">
						{#if appt}
							{#if whenAt(appt)}<span class="appt">{whenAt(appt)}</span>{/if}
						{:else if stamp && due}
							<DateChip
								path={item.file}
								offset={item.pos}
								kind={stamp.kind}
								ts={due}
								compact
								{overdue}
								label={when(stamp)}
								note={noteOf(stamp)}
							/>
						{/if}
					</span>
					<!-- org's category; the headings it's under show on hover, as org echoes them. -->
					<span class="category" title={[categoryOf(item), ...item.olp].join(' › ')}
						><span class="cat">{categoryOf(item)}</span>{#if item.olp.length}<span class="olp"
								>› {item.olp.join(' › ')}</span
							>{/if}</span
					>
					{#if tagsOf(item).length}
						<span class="tags">:{tagsOf(item).join(':')}:</span>
					{/if}
				</div>
				{#if habitCells(item)}
					{@const cells = habitCells(item)!}
					<button
						type="button"
						class="habit"
						aria-haspopup="dialog"
						aria-label={`Habit: done ${cells.filter((c) => c.done).length} of the last ${cells.length} days. Details`}
						onclick={() => (app.habitSheet = { path: item.file, pos: item.pos })}
						><HabitGraph {cells} {today} /></button
					>
				{/if}
				<div class="end">
					{#if onTop}
						<button
							type="button"
							class="more top"
							aria-label={`Only items under the top heading of “${item.title}”`}
							title="Only items under this top-level heading"
							onclick={() => onTop(item)}><Icon name="flag" size={14} /></button
						>
					{/if}
					<button
						type="button"
						class="more"
						aria-haspopup="dialog"
						aria-label={`Edit “${item.title}”`}
						title={`${shortDate(due?.date ?? today)} — edit it, or add notes`}
						onclick={() => edit(item)}><Icon name="edit" size={16} /></button
					>
				</div>
			</div>
		</SwipeRow>
	</li>
{/snippet}

{#if items.length === 0}
	<p class="empty">{empty}</p>
{:else}
	<ul class="agenda">
		{#each rows as row (row.key)}
			{#if row.kind === 'grid'}
				<li class="grid-line" aria-hidden="true">
					<span class="gt">{row.time}</span><span class="rule"></span>
				</li>
			{:else if row.kind === 'now'}
				<li class="now-line">
					<span class="gt">{row.time}</span><span class="tag">now</span><span class="rule"></span>
				</li>
			{:else if row.kind === 'item'}
				{@render itemRow(row.item)}
			{/if}
		{/each}
	</ul>
{/if}

<style>
	.grid-line,
	.now-line {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.15rem 0 0.15rem 0.2rem;
		color: var(--text-faint);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
	}
	.grid-line .rule {
		flex: 1;
		border-top: 1px dashed var(--border);
	}
	.now-line {
		color: var(--todo);
		font-weight: 650;
	}
	/* "now" on its own, then the line: the line never runs through the word. */
	.now-line .tag {
		flex: none;
		color: var(--todo);
		font-size: 0.72rem;
	}
	.now-line .rule {
		flex: 1;
		border-top: 1.5px solid var(--todo);
	}
	/* The habit's graph: its own line under the title, the whole row a button. */
	.habit {
		grid-area: habit;
		display: flex;
		width: 100%;
		margin: 0.4rem 0 0.1rem;
		padding: 0.2rem 0;
		border: 0;
		border-radius: 6px;
		background: none;
		cursor: pointer;
	}
	.habit:focus-visible {
		outline: 2px solid var(--focus);
		outline-offset: 2px;
	}
	.empty {
		margin: 0;
		padding: 0.9rem 0;
		color: var(--text-faint);
		font-size: 0.88rem;
	}
	.agenda {
		margin: 0;
		padding: 0;
		list-style: none;
		/* Rows stack by the list's own width (a phone, or a side panel). */
		container-type: inline-size;
	}
	.item {
		display: grid;
		grid-template-columns: 2.4rem minmax(0, 1fr) auto;
		grid-template-areas:
			'tick main end'
			'tick meta end'
			'tick habit habit';
		align-items: start;
		gap: 0.15rem 0;
		padding: 0.6rem 0;
		border-bottom: 1px solid var(--border);
	}
	.row:last-child .item {
		border-bottom: 0;
	}
	/* The circle marks it done, in the colour of its state. */
	.tick {
		grid-area: tick;
		display: grid;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		margin: -0.5rem 0 -0.5rem -0.6rem;
		padding: 0;
		border: 0;
		border-radius: 50%;
		background: none;
		color: var(--text-muted);
		cursor: pointer;
	}
	.tick.plain {
		color: var(--text-faint);
		cursor: default;
	}
	.tick.todo {
		color: var(--todo);
	}
	.tick.next {
		color: var(--next);
	}
	.tick.wait {
		color: var(--wait);
	}
	.tick.done {
		color: var(--done);
	}
	.ring {
		display: grid;
		place-items: center;
		width: 1.2rem;
		height: 1.2rem;
		border: 1.5px solid currentColor;
		border-radius: 50%;
		transition: background-color 0.15s var(--ease);
	}
	.ring :global(svg) {
		opacity: 0;
		stroke-width: 2.75;
		transition: opacity 0.15s var(--ease);
	}
	.tick:hover .ring {
		background: color-mix(in oklab, currentColor 14%, transparent);
	}
	.tick:hover .ring :global(svg) {
		opacity: 0.8;
	}
	.tick[aria-checked='true'] .ring {
		border-color: var(--done);
		background: var(--done);
		color: var(--surface);
	}
	.tick[aria-checked='true'] .ring :global(svg) {
		opacity: 1;
	}
	.main {
		grid-area: main;
		min-width: 0;
		font-size: 0.95rem;
		line-height: 1.45;
		overflow-wrap: anywhere;
	}
	/* The keyword as org shows it: bold and coloured, in line with the heading. */
	.state {
		margin-right: 0.2em;
		font-size: 1.22em;
		line-height: 1;
	}
	.state :global(.kw) {
		height: auto;
		padding: 0;
		background: none;
		letter-spacing: 0.03em;
		vertical-align: 0.03em;
	}
	.prio {
		margin-right: 0.2em;
		color: var(--text-muted);
		font-size: 0.86em;
		font-weight: 650;
	}
	.prio.a {
		color: var(--danger);
	}
	.title {
		color: var(--text);
		font-weight: 550;
		text-decoration: none;
	}
	.title:hover {
		color: var(--accent);
	}
	.done .title {
		color: var(--text-muted);
		font-weight: 500;
	}
	.has-notes {
		display: inline-flex;
		align-items: center;
		gap: 0.2rem;
		margin-left: 0.35rem;
		color: var(--text-muted);
		font-size: 0.76rem;
		font-variant-numeric: tabular-nums;
		font-weight: 600;
		vertical-align: -0.08em;
	}
	.has-notes.complete {
		color: var(--done);
	}
	.meta {
		grid-area: meta;
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
		min-width: 0;
		color: var(--text-muted);
		font-size: 0.8rem;
		line-height: 1.35rem;
		white-space: nowrap;
	}
	.when {
		flex: none;
	}
	.when:not(:has(> *)) {
		display: none;
	}
	.appt {
		color: var(--text-2);
		font-variant-numeric: tabular-nums;
		font-weight: 550;
	}
	/* The headings it's under show when there's room for them, whole. */
	.category {
		display: flex;
		flex: 1 1 0;
		flex-wrap: wrap;
		gap: 0 0.3em;
		min-width: 3rem;
		height: 1.35rem;
		overflow: hidden;
	}
	.cat {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.tags {
		flex: 0 1 auto;
		max-width: 55%;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.end {
		grid-area: end;
		display: flex;
		align-items: center;
		gap: 0.15rem;
		margin-block: -0.2rem;
	}
	/* Room for org's own line: category, when, the heading, its tags at the right. */
	@container (min-width: 46rem) {
		.item {
			grid-template-columns: 2.4rem 5.5rem 11.5rem minmax(0, 1fr) fit-content(14rem) auto;
			grid-template-areas:
				'tick category when main tags end'
				'. . . habit habit habit';
			align-items: baseline;
			gap: 0 0.5rem;
			padding: 0.45rem 0;
		}
		.tick,
		.end {
			align-self: start;
		}
		.meta {
			display: contents;
		}
		.category {
			grid-area: category;
		}
		.when,
		.when:not(:has(> *)) {
			display: block;
			grid-area: when;
		}
		.tags {
			grid-area: tags;
			max-width: none;
		}
		.category,
		.when,
		.tags {
			color: var(--text-muted);
			font-size: 0.82rem;
			white-space: nowrap;
		}
		.olp {
			display: none;
		}
		/* The hours in the same column as the times. */
		.grid-line,
		.now-line {
			padding-left: 8.9rem;
		}
	}
	@container (max-width: 45.99rem) {
		.when :global(.note) {
			display: none;
		}
	}
	.more {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border: 0;
		border-radius: 7px;
		background: none;
		color: var(--text-faint);
	}
	/* Touch screens: the filter by heading stays for screen readers and
	   keyboards; the pencil is there to tap (a swipe or a long press opens the
	   same sheet). */
	@media (pointer: coarse) {
		.more {
			width: 2.75rem;
			height: 2.75rem;
			margin: -0.35rem -0.4rem -0.35rem 0;
		}
		.more.top:not(:focus-visible) {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip-path: inset(50%);
			white-space: nowrap;
		}
		/* The state chip's tap area, past its edges. */
		.state :global(button.kw) {
			position: relative;
		}
		.state :global(button.kw)::after {
			position: absolute;
			inset: -0.6rem -0.2rem;
			content: '';
		}
	}
	.more:hover,
	.more:focus-visible {
		background: var(--surface-2);
		color: var(--accent);
	}
	/* A phone, or a side panel: each task has its time, so the empty hours go. */
	@container (max-width: 35rem) {
		.grid-line {
			display: none;
		}
	}
</style>
