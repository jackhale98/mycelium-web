<script lang="ts">
	// Writing a formula for the selected field of the table sheet. It keeps the
	// keyboard while the table below is used to point: a tap on a field or a
	// column puts a reference to it at the cursor. What the formula gives shows
	// as it's typed.
	import { onMount, tick, untrack } from 'svelte';
	import {
		fieldName,
		formulaFor,
		formulaScope,
		parseFormulas,
		quickFormula,
		recalculate,
		refsToRc,
		setFormula,
		type FormulaContext,
		type Quick,
		type TableRow,
	} from '$lib/org';
	import { composing } from '../actions/keys';

	let {
		rows,
		line,
		column,
		formulas,
		context,
		name,
		start,
		scope: asked,
		done,
		cancel,
	}: {
		rows: TableRow[];
		line: number;
		column: number;
		formulas: string[];
		context: FormulaContext;
		/** The column's name. */
		name: string;
		/** Typed already, after "=". */
		start: string | null;
		scope: 'field' | null;
		/** Called with the new `#+TBLFM` line. */
		done: (formulas: string) => void;
		cancel: () => void;
	} = $props();

	const QUICK: [Quick, string][] = [
		['vsum', 'Sum'],
		['vmean', 'Average'],
		['vmin', 'Min'],
		['vmax', 'Max'],
		['vcount', 'Count'],
	];

	const list = $derived(parseFormulas(formulas[0] ?? ''));
	const existing = (scope: 'field' | 'column') =>
		formulaFor(rows, list, line, column, scope, context);

	let input: HTMLInputElement | undefined = $state();
	let scope = $state<'field' | 'column'>(
		untrack(() => asked ?? (existing('field') ? 'field' : formulaScope(rows, line))),
	);
	const was = $derived(existing(scope));
	let text = $state(untrack(() => start ?? was?.rhs ?? ''));

	const rhs = $derived(refsToRc(text.trim().replace(/^:?=\s*/, '')));
	const lhs = $derived(
		was?.lhs ?? (scope === 'column' ? `$${column + 1}` : fieldName(rows, line, column)),
	);
	const several = $derived(scope === 'field' && !!was && /\.\.|^@[^$]*$/.test(was.lhs));

	/** What it gives in this field, or why nothing. */
	const gives = $derived.by((): { value: string } | { why: string } | null => {
		if (!rhs) return null;
		if (rhs.includes('::')) return { why: 'A formula can’t have :: in it' };
		const next = parseFormulas(setFormula(formulas[0] ?? '', was?.lhs ?? null, { lhs, rhs }));
		const r = recalculate(rows, next, context, { settled: true });
		if ('error' in r) return { why: r.error };
		const problem = r.problems.find((p) => p.formula.lhs === lhs);
		if (problem) return { why: problem.why };
		const row = r.rows[line];
		const value = row && !row.rule ? (row.cells[column] ?? '') : '';
		return value === '#ERROR' ? { why: 'That can’t be worked out yet' } : { value };
	});
	const usable = $derived(rhs ? !rhs.includes('::') : !!was);

	onMount(() => {
		input?.focus();
		input?.setSelectionRange(text.length, text.length);
	});

	function choose(next: 'field' | 'column') {
		if (next === scope) return;
		const untouched = text === (was?.rhs ?? '');
		scope = next;
		if (untouched) text = existing(next)?.rhs ?? '';
		input?.focus();
	}
	async function put(value: string, at: number) {
		text = value;
		await tick();
		input?.focus();
		input?.setSelectionRange(at, at);
	}
	function quick(fn: Quick) {
		const value = quickFormula(rows, line, column, scope, fn);
		void put(value, value.length);
	}

	/** Two decimals, as for money, or as many as there are. */
	const TWO = /;\s*%\.2f\s*$/;
	const rounded = $derived(TWO.test(text));
	const round = () => {
		const value = rounded ? text.replace(TWO, '') : `${text.trimEnd()};%.2f`;
		void put(value, value.length);
	};

	/** Put in the field in `row`, or (null) the column in the same row, at the cursor. */
	export function pick(row: number | null, col: number) {
		if (col === column && (row === null || row === line)) return;
		const ref = row === null || row === line ? `$${col + 1}` : fieldName(rows, row, col);
		const from = input?.selectionStart ?? text.length;
		const to = input?.selectionEnd ?? from;
		// Picking again changes the one just picked.
		const before = text.slice(0, from).replace(/(?:@(?:\d+|[<>]+))?\$\d+$/, '');
		void put(before + ref + text.slice(to), before.length + ref.length);
	}

	function use() {
		if (!usable) return;
		done(setFormula(formulas[0] ?? '', was?.lhs ?? null, rhs ? { lhs, rhs } : null));
	}
	const discard = () => done(setFormula(formulas[0] ?? '', was?.lhs ?? null, null));

	const keep = (e: Event) => e.preventDefault();
</script>

<div class="writer" role="group" aria-label={`Formula for ${name}`}>
	<div class="segmented" role="radiogroup" aria-label="It fills">
		<button
			type="button"
			role="radio"
			aria-checked={scope === 'column'}
			onmousedown={keep}
			onclick={() => choose('column')}>Whole column</button
		>
		<button
			type="button"
			role="radio"
			aria-checked={scope === 'field'}
			onmousedown={keep}
			onclick={() => choose('field')}>{several ? 'These fields' : 'This field'}</button
		>
	</div>
	<label class="line">
		<span aria-hidden="true">=</span>
		<input
			bind:this={input}
			bind:value={text}
			aria-label="Formula"
			aria-describedby="formula-gives"
			autocapitalize="off"
			autocomplete="off"
			autocorrect="off"
			spellcheck="false"
			enterkeyhint="done"
			onkeydown={(e) => {
				if (e.key === 'Enter' && !composing(e)) {
					e.preventDefault();
					use();
				} else if (e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					cancel();
				}
			}}
		/>
	</label>
	<div class="quick" role="group" aria-label="Ready-made">
		{#each QUICK as [fn, what] (fn)}
			<button type="button" onmousedown={keep} onclick={() => quick(fn)}>{what}</button>
		{/each}
		<button
			type="button"
			aria-label=".00, two decimals"
			title="Two decimals"
			aria-pressed={rounded}
			disabled={!rounded && (!rhs || rhs.includes(';'))}
			onmousedown={keep}
			onclick={round}>.00</button
		>
	</div>
	<div class="foot">
		<p id="formula-gives" role="status">
			{#if !gives}
				Pick fields from the table.
			{:else if 'why' in gives}
				{gives.why}.
			{:else}
				Gives <b>{gives.value || 'nothing'}</b>{scope === 'column' ? ' in this row' : ''}
			{/if}
		</p>
		{#if was}<button type="button" class="btn small" onclick={discard}>Remove</button>{/if}
		<button type="button" class="btn small" onclick={cancel}>Cancel</button>
		<button type="button" class="btn small primary" disabled={!usable} onclick={use}>Use</button>
	</div>
</div>

<style>
	.writer {
		display: grid;
		gap: 0.55rem;
	}
	.segmented {
		justify-self: start;
	}
	.foot {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	p {
		flex: 1;
		min-width: 0;
		margin: 0;
		color: var(--text-muted);
		font-size: 0.82rem;
		line-height: 1.35;
		overflow-wrap: anywhere;
	}
	p b {
		color: var(--text);
	}
	.line {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding-left: 0.75rem;
		border: 1px solid var(--border-strong);
		border-radius: 10px;
		background: var(--surface);
	}
	.line:focus-within {
		border-color: var(--accent);
		box-shadow: 0 0 0 1px var(--accent);
	}
	.line span {
		color: var(--text-muted);
		font-family: var(--font-mono);
	}
	.line input {
		flex: 1;
		min-width: 0;
		min-height: 2.6rem;
		padding: 0.4rem 0.75rem 0.4rem 0;
		border: 0;
		background: none;
		color: var(--text);
		font-family: var(--font-mono);
		font-size: 0.9rem;
		outline: none;
	}
	.quick {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
	}
	.quick button {
		padding: 0.35rem 0.7rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--surface);
		color: var(--text-2);
		font-size: 0.82rem;
	}
	.quick button:hover {
		background: var(--surface-2);
	}
	.quick button:disabled {
		opacity: 0.45;
	}
	.quick [aria-pressed='true'] {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--text);
	}
	@media (pointer: coarse) {
		.line input {
			font-size: 16px;
		}
		.quick button {
			min-height: 2.5rem;
			padding: 0.35rem 0.65rem;
		}
	}
</style>
