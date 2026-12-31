<script lang="ts">
	import type { OrgTimestamp, PlanningKind } from '$lib/org';
	import { dateField } from '../actions/date-field';
	import Icon from '../components/Icon.svelte';
	import { app } from '../state.svelte';
	import { todayDate } from '../today.svelte';
	import { relativeDay, repeatWords, tsLabel } from '../util';

	let {
		path,
		offset,
		kind,
		ts,
		editable = true,
		compact = false,
		label,
		note,
		overdue = false,
	}: {
		path: string;
		offset: number;
		kind: PlanningKind;
		ts: OrgTimestamp;
		editable?: boolean;
		compact?: boolean;
		/** Replaces the date text (e.g. org's "In 3 d."). */
		label?: string;
		/** A word after it that a narrow list can leave out (its colour says it too). */
		note?: string | undefined;
		overdue?: boolean;
	} = $props();

	let input: HTMLInputElement | undefined = $state();

	const LABEL = { DEADLINE: 'Deadline', SCHEDULED: 'Scheduled', CLOSED: 'Closed' } as const;
	const ICON = { DEADLINE: 'alert', SCHEDULED: 'calendar', CLOSED: 'check' } as const;
	const value = $derived(ts.time ? `${ts.date}T${ts.time}` : ts.date);
	const text = $derived(
		compact
			? (label ?? tsLabel(ts))
			: `${LABEL[kind]} ${label ?? tsLabel(ts)}${ts.repeater ? ` · ↻ ${ts.repeater}` : ''}`,
	);
	/** The same in words: org's agenda is terse (`Sched. 2x`). */
	const words = $derived(
		`${LABEL[kind]} ${relativeDay(ts.date, todayDate()).toLowerCase()}${ts.time ? ` at ${ts.time}` : ''}${ts.repeater ? `, repeats ${repeatWords(ts.repeater)}` : ''}`,
	);

	/**
	 * Open the platform's own date picker; for a task in a list on a touch
	 * screen, the sheet with Today, Tomorrow, next week and the rest.
	 */
	function pick() {
		if (compact && kind !== 'CLOSED' && matchMedia('(pointer: coarse)').matches) {
			app.quickSheet = { kind: kind === 'DEADLINE' ? 'deadline' : 'schedule', path, pos: offset };
			return;
		}
		if (!input) return;
		try {
			input.showPicker();
		} catch {
			input.focus();
			input.click();
		}
	}
</script>

{#if editable}
	<span
		class="date {kind.toLowerCase()}"
		class:overdue
		class:compact
		class:ahead={ts.date > todayDate()}
	>
		<button
			type="button"
			class="face"
			onclick={pick}
			title={compact ? `${words} — ${ts.raw}` : `${ts.raw} — click to change`}
			aria-label={`${[text, note, compact && ts.repeater].filter(Boolean).join(' ')}${compact ? ` (${words})` : ''}, change ${LABEL[kind].toLowerCase()} date`}
			>{#if !compact}<Icon name={ICON[kind]} size={13} />{/if}{text}{#if note}{' '}<span
					class="note">{note}</span
				>{/if}{#if compact && ts.repeater}{' '}<span class="rep">{ts.repeater}</span>{/if}</button
		>
		<input
			bind:this={input}
			class="picker"
			type={ts.time ? 'datetime-local' : 'date'}
			{value}
			tabindex="-1"
			aria-hidden="true"
			use:dateField={{
				value,
				commit: (next) => app.setPlanningDate(path, offset, kind, next),
			}}
		/>
		{#if kind !== 'CLOSED'}
			<button
				type="button"
				class="clear"
				aria-label={`Remove ${LABEL[kind].toLowerCase()} date`}
				title="Remove"
				onclick={() => app.setPlanningDate(path, offset, kind, null)}
				><Icon name="close" size={11} /></button
			>
		{/if}
	</span>
{:else}
	<span class="date {kind.toLowerCase()}"
		><span class="face"><Icon name={ICON[kind]} size={13} />{text}</span></span
	>
{/if}

<style>
	.date {
		position: relative;
		display: inline-flex;
		align-items: center;
		height: 1.9rem;
		border-radius: 999px;
		font-size: 0.78rem;
		font-weight: 550;
		white-space: nowrap;
	}
	.face {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
		height: 100%;
		padding: 0 0.85rem;
		border: 0;
		border-radius: inherit;
		background: none;
		color: inherit;
		font: inherit;
	}
	button.face {
		cursor: pointer;
	}
	button.face:hover {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.picker {
		position: absolute;
		bottom: 0;
		left: 0.5rem;
		width: 1px;
		height: 1px;
		padding: 0;
		border: 0;
		opacity: 0;
		pointer-events: none;
	}
	.clear {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		margin-right: 0.25rem;
		margin-left: -0.45rem;
		border: 0;
		border-radius: 50%;
		background: none;
		color: inherit;
		opacity: 0.45;
		transition: opacity 0.15s var(--ease);
	}
	.date:hover .clear,
	.clear:focus-visible {
		opacity: 0.75;
	}
	.clear:hover {
		background: color-mix(in oklab, currentColor 15%, transparent);
		opacity: 1;
	}
	/* In a list: plain coloured words, as in org's agenda, and no room kept for
	   a × that only shows on hover. */
	.compact {
		height: 1.35rem;
		border-radius: 6px;
		font-size: inherit;
		font-variant-numeric: tabular-nums;
	}
	.compact .face {
		padding: 0;
	}
	.compact .face:hover {
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	.compact .face {
		gap: 0.3rem;
	}
	.rep {
		color: var(--text-muted);
		font-weight: 500;
	}
	.compact .clear {
		position: absolute;
		right: -1.5rem;
		width: 1.4rem;
		height: 1.4rem;
		margin: 0;
		opacity: 0;
		pointer-events: none;
	}
	.compact:hover .clear,
	.compact .clear:focus-visible {
		background: var(--surface-2);
		opacity: 1;
		pointer-events: auto;
	}
	.deadline {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.scheduled {
		background: var(--next-soft);
		color: var(--next);
	}
	.date.overdue {
		background: var(--danger-soft);
		color: var(--danger);
		box-shadow: inset 0 0 0 1px currentColor;
	}
	/* Red is for today and late; a deadline days off yet only warms up. */
	.date.compact,
	.date.compact.overdue {
		border: 0;
		outline: 0;
		background: none;
		box-shadow: none;
	}
	.date.compact.deadline.ahead {
		color: var(--warn);
	}
	.date.compact.scheduled.overdue {
		color: var(--todo);
	}
	.closed {
		background: var(--done-soft);
		color: var(--done);
	}
	@media (hover: none) {
		.clear {
			opacity: 0.6;
		}
		/* The sheet the chip opens can take the date off. */
		.compact .clear {
			display: none;
		}
	}
	/* The chip stays slim; a finger gets more than it shows. */
	@media (pointer: coarse) {
		.date:not(.compact) {
			height: 2.35rem;
			font-size: 0.85rem;
		}
		.date:not(.compact) .face {
			padding: 0 1rem;
		}
		.date:not(.compact) .clear {
			width: 2rem;
			height: 2rem;
			margin-right: 0.2rem;
			margin-left: -0.6rem;
		}
		.compact .face::after {
			position: absolute;
			inset: -0.5rem 0;
			content: '';
		}
	}
</style>
