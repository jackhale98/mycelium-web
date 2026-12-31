<script lang="ts">
	// Edit an org table as a grid of fields (a sheet from the bottom on
	// phones): text boxes instead of space-padded text, so narrow screens and
	// on-screen keyboards work. The first column stays in view while the grid
	// scrolls sideways; for wide tables, "One row" shows a row as a short form
	// labelled by the header. Fields a formula fills are worked out again after
	// each change. Saving writes the table back aligned exactly as
	// org-table-align would, and its #+TBLFM line with it.
	import { closeOnBackdrop } from '../actions/close-on-backdrop';
	import { fitKeyboard } from '../actions/fit-keyboard';
	import { composing } from '../actions/keys';
	import { sheetGestures } from '../actions/sheet-gestures';
	import { tick } from 'svelte';
	import {
		cleanCell,
		deleteColumn,
		deleteRow,
		formulaContext,
		formulaFields,
		insertColumn,
		insertRow,
		insertRule,
		moveColumn,
		moveRow,
		parseFormulas,
		recalculate,
		shiftAll,
		tableSource,
		type FormulaContext,
		type Problem,
		type Shift,
		type TableRow,
	} from '$lib/org';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';
	import TableFormula from './TableFormula.svelte';
	import TabRefused from './TabRefused.svelte';

	let dialog: HTMLDialogElement | undefined = $state();
	let grid: HTMLDivElement | undefined = $state();

	type Edit = { path: string; offset: number; before: string; done?: () => void };
	let editing = $state<Edit | null>(null);
	let rows = $state.raw<TableRow[]>([]);
	/** What follows `#+TBLFM:` on each such line under the table. */
	let formulas = $state.raw<string[]>([]);
	let context = $state.raw<FormulaContext>({});
	let problems = $state.raw<Problem[]>([]);
	/** Why no formula is worked out. */
	let stuck = $state<string | null>(null);
	/** Fields that aren't what their formulas give, before anything is changed here. */
	let stale = $state(false);
	/** Writing a formula, for the selected field: taps on the table go into it. */
	let writing = $state<{ start: string | null; scope: 'field' | null } | null>(null);
	let formula: ReturnType<typeof TableFormula> | undefined = $state();
	let sel = $state({ row: 0, col: 0 });
	let mode = $state<'grid' | 'row'>('grid');
	let error = $state<string | null>(null);

	const sheet = $derived(app.tableSheet);
	const columns = $derived(Math.max(1, ...rows.flatMap((r) => (r.rule ? [] : [r.cells.length]))));
	const hasHeader = $derived(rows.length > 1 && !rows[0]!.rule && !!rows[1]!.rule);
	const dataRows = $derived(rows.flatMap((r, i) => (r.rule ? [] : [i])));
	const list = $derived(parseFormulas(formulas[0] ?? ''));
	const filled = $derived(
		list.length
			? formulaFields(rows, list, context)
			: (new Map() as ReturnType<typeof formulaFields>),
	);
	const filler = $derived(filled.get(`${sel.row},${sel.col}`));
	const label = (c: number) =>
		(hasHeader && !rows[0]!.rule ? rows[0]!.cells[c]?.trim() : '') || `Column ${c + 1}`;

	$effect(() => {
		if (!dialog) return;
		if (sheet && !dialog.open) open(sheet);
		else if (!sheet && dialog.open) dialog.close();
	});

	function open(s: { path: string; offset: number; done?: () => void }) {
		const file = app.vault.file(s.path);
		const t = file && tableSource(file.source, s.offset);
		if (!file || !t) {
			app.tableSheet = null;
			return;
		}
		editing = {
			path: s.path,
			offset: s.offset,
			before: file.source.slice(t.from, t.to),
			...(s.done ? { done: s.done } : {}),
		};
		rows = t.table.rows;
		formulas = t.formulas;
		context = formulaContext(file.source, t.from, file.index.keywords);
		writing = null;
		stale = false;
		problems = [];
		stuck = null;
		const now = list.length ? recalculate(rows, list, context, { settled: true }) : null;
		if (now && 'error' in now) stuck = now.error;
		else if (now) {
			problems = now.problems;
			stale = now.rows.some(
				(r, i) =>
					!r.rule && r.cells.some((c, k) => c !== ((rows[i] as typeof r).cells[k] ?? '').trim()),
			);
		}
		const first = rows.findIndex((r, i) => !r.rule && !(i === 0 && rows[1]?.rule));
		sel = { row: first === -1 ? 0 : first, col: 0 };
		mode = 'grid';
		error = null;
		dialog!.showModal();
		void focusCell();
	}

	function close() {
		const done = editing?.done;
		clearTimeout(timer);
		timer = undefined;
		app.tableSheet = null;
		editing = null;
		// After the dialog has gone (and the keyboard with it): show the table again.
		if (done) requestAnimationFrame(() => requestAnimationFrame(done));
	}

	/** Work every formula out, after something changed. Only their own fields are touched. */
	function work() {
		clearTimeout(timer);
		timer = undefined;
		stale = false;
		if (!list.length) {
			problems = [];
			stuck = null;
			return;
		}
		const r = recalculate(rows, list, context, { settled: true });
		stuck = 'error' in r ? r.error : null;
		if ('error' in r) return;
		problems = r.problems;
		const width = Math.max(columns, ...[...filled.keys()].map((k) => Number(k.split(',')[1]) + 1));
		rows = rows.map((row, i) => {
			const done = r.rows[i]!;
			if (row.rule || done.rule) return row;
			const cells = Array.from({ length: Math.min(width, done.cells.length) }, (_, c) =>
				filled.has(`${i},${c}`) ? done.cells[c]! : (row.cells[c] ?? ''),
			);
			return { cells };
		});
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	/** Typing: work formulas out when it pauses. */
	function typed() {
		if (!list.length) return;
		clearTimeout(timer);
		timer = setTimeout(work, 150);
	}

	function save() {
		if (!editing) return;
		if (timer) work();
		const clean = rows.map((r) => (r.rule ? r : { cells: r.cells.map(cleanCell) }));
		if (app.replaceTable(editing.path, editing.offset, editing.before, clean, formulas)) close();
		else if (!app.follower)
			error = 'This table changed while you were editing it (a sync, or another editor).';
	}

	async function focusCell() {
		await tick();
		const el = (mode === 'grid' ? grid : dialog)?.querySelector<HTMLInputElement>(
			mode === 'grid'
				? `input[data-r="${sel.row}"][data-c="${sel.col}"]`
				: `input[data-c="${sel.col}"]`,
		);
		el?.focus();
		el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	const setCell = (r: number, c: number, value: string) => {
		const row = rows[r];
		if (!row || row.rule) return;
		const cells = [...row.cells];
		while (cells.length < columns) cells.push('');
		// "=" in an empty field starts a formula, as in org (":=" for this field
		// alone) and spreadsheets. (=verbatim= text isn't one.)
		const asked = /^:?=?$/.test(cells[c] ?? '') && /^(:?)=(|.*[^=])$/.exec(value);
		if (asked) {
			cells[c] = '';
			rows = rows.with(r, { cells });
			write(asked[2]!, asked[1] ? 'field' : null);
			return;
		}
		cells[c] = value;
		rows = rows.with(r, { cells });
		typed();
	};

	/** Open the formula line for the selected field, with `start` typed in it. */
	function write(start: string | null = null, scope: 'field' | null = null) {
		if (!rows[sel.row] || rows[sel.row]!.rule) return;
		mode = 'grid';
		writing = { start, scope };
		// There's less room for the table now: keep the field in view.
		void tick().then(() =>
			grid?.querySelector('td.sel')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
		);
	}
	function wrote(next: string) {
		formulas = [next, ...formulas.slice(1)];
		writing = null;
		work();
		void focusCell();
	}

	/** Enter in a field: the same field one row down (a new row at the end), as in org. */
	function down(r: number, c: number) {
		let next = r + 1;
		while (next < rows.length && rows[next]!.rule) next += 1;
		if (next >= rows.length) {
			rows = insertRow(rows, rows.length);
			next = rows.length - 1;
			work();
		}
		sel = { row: next, col: c };
		void focusCell();
	}

	// Row and column tools act on the selected field.
	function act(kind: string) {
		const { row, col } = sel;
		// Formulas keep pointing at the same rows and columns, which they count without rules.
		const count = (line: number) => rows.slice(0, line).filter((r) => !r.rule).length;
		const shift = (change: Shift) => (formulas = shiftAll(formulas, change));
		const swap = (to: number) => {
			if (rows[row]?.rule || rows[to]?.rule) return;
			shift({ what: 'row', swap: [count(row), count(to)] });
		};
		if (timer) work();
		switch (kind) {
			case 'row-add':
				shift({ what: 'row', insert: count(row + 1) });
				rows = insertRow(rows, row + 1);
				sel = { row: row + 1, col };
				break;
			case 'row-del':
				if (dataRows.length <= 1) return;
				if (!rows[row]?.rule) shift({ what: 'row', remove: count(row) });
				rows = deleteRow(rows, row);
				sel = { row: Math.min(row, rows.length - 1), col };
				if (rows[sel.row]?.rule) sel = { row: Math.max(0, sel.row - 1), col };
				break;
			case 'row-up':
				if (row <= 0) return;
				swap(row - 1);
				rows = moveRow(rows, row, -1);
				sel = { row: row - 1, col };
				break;
			case 'row-down':
				if (row >= rows.length - 1) return;
				swap(row + 1);
				rows = moveRow(rows, row, 1);
				sel = { row: row + 1, col };
				break;
			case 'col-add':
				shift({ what: 'column', insert: col + 1 });
				rows = insertColumn(rows, col + 1);
				sel = { row, col: col + 1 };
				break;
			case 'col-del':
				if (columns <= 1) return;
				shift({ what: 'column', remove: col });
				rows = deleteColumn(rows, col);
				sel = { row, col: Math.min(col, columns - 2) };
				break;
			case 'col-left':
				if (col <= 0) return;
				shift({ what: 'column', swap: [col, col - 1] });
				rows = moveColumn(rows, col, -1);
				sel = { row, col: col - 1 };
				break;
			case 'col-right':
				if (col >= columns - 1) return;
				shift({ what: 'column', swap: [col, col + 1] });
				rows = moveColumn(rows, col, 1);
				sel = { row, col: col + 1 };
				break;
			case 'header':
				if (hasHeader) rows = deleteRow(rows, 1);
				else rows = insertRule(rows, 1);
				break;
		}
		work();
		void focusCell();
	}

	/** In "One row" mode: step through the rows that hold data. */
	function step(by: -1 | 1) {
		const i = dataRows.indexOf(sel.row);
		const next = dataRows[i + by];
		if (next !== undefined) sel = { row: next, col: sel.col };
		void focusCell();
	}

	const keep = (e: Event) => e.preventDefault();
</script>

<dialog
	use:sheetGestures
	use:closeOnBackdrop={close}
	use:fitKeyboard
	bind:this={dialog}
	class="sheet"
	aria-labelledby="table-title"
	onclose={close}
>
	{#if editing}
		<div class="body" class:writing>
			<header>
				<h2 id="table-title">Edit table</h2>
				<div class="views" role="radiogroup" aria-label="View">
					<button
						type="button"
						role="radio"
						aria-checked={mode === 'grid'}
						onclick={() => {
							mode = 'grid';
							void focusCell();
						}}>Grid</button
					>
					<button
						type="button"
						role="radio"
						aria-checked={mode === 'row'}
						onclick={() => {
							mode = 'row';
							void focusCell();
						}}>One row</button
					>
				</div>
				<button type="button" class="x" aria-label="Close without saving" onclick={close}
					><Icon name="close" size={16} /></button
				>
			</header>

			{#if writing}
				<TableFormula
					bind:this={formula}
					{rows}
					line={sel.row}
					column={sel.col}
					{formulas}
					{context}
					name={label(sel.col)}
					start={writing.start}
					scope={writing.scope}
					done={wrote}
					cancel={() => {
						writing = null;
						void focusCell();
					}}
				/>
			{/if}
			<div class="tools" role="toolbar" aria-label="Rows and columns" hidden={!!writing}>
				<div class="strip">
					<span class="group" role="group" aria-label="Row">
						<span class="what">Row</span>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('row-up')}
							aria-label="Move row up"><Icon name="arrowUp" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('row-down')}
							aria-label="Move row down"><Icon name="arrowDown" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('row-add')}
							aria-label="Add row below"><Icon name="plus" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('row-del')}
							aria-label="Delete row"><Icon name="trash" size={15} /></button
						>
					</span>
					<span class="group" role="group" aria-label="Column">
						<span class="what">Column</span>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('col-left')}
							aria-label="Move column left"><Icon name="chevronLeft" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('col-right')}
							aria-label="Move column right"><Icon name="chevronRight" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('col-add')}
							aria-label="Add column to the right"><Icon name="plus" size={15} /></button
						>
						<button
							type="button"
							onmousedown={keep}
							onclick={() => act('col-del')}
							aria-label="Delete column"><Icon name="trash" size={15} /></button
						>
					</span>
					<label class="header-toggle">
						<input type="checkbox" checked={hasHeader} onchange={() => act('header')} />
						Header row
					</label>
				</div>
				<button
					type="button"
					class="fx"
					class:on={filler}
					onmousedown={keep}
					onclick={() => write()}
					aria-label={filler
						? `Change the formula ${filler.rhs}`
						: 'Formula for this field or column'}
				>
					<i aria-hidden="true"></i><span>{filler ? filler.rhs : 'Formula'}</span>
				</button>
			</div>

			{#if mode === 'grid'}
				<div class="grid" bind:this={grid}>
					<table>
						{#if writing}
							<thead>
								<tr>
									{#each { length: columns } as _, c (c)}
										<th scope="col">
											<button
												type="button"
												onmousedown={keep}
												onclick={() => formula?.pick(null, c)}
												aria-label={`$${c + 1}: put in ${label(c)}, column ${c + 1}`}
												>${c + 1}</button
											>
										</th>
									{/each}
								</tr>
							</thead>
						{/if}
						<tbody>
							{#each rows as row, r (r)}
								{#if row.rule}
									<tr class="rule" aria-hidden="true"><td colspan={columns}></td></tr>
								{:else}
									<tr class:head={hasHeader && r === 0}>
										{#each { length: columns } as _, c (c)}
											{@const done = filled.has(`${r},${c}`)}
											{@const where = `${
												hasHeader && r === 0
													? `Header, column ${c + 1}`
													: `Row ${dataRows.indexOf(r) + (hasHeader ? 0 : 1)}, ${label(c)}`
											}${done ? ', from a formula' : ''}`}
											<td class:sel={sel.row === r && sel.col === c} class:done>
												{#if writing}
													<!-- Into the formula, which keeps the keyboard. -->
													<button
														type="button"
														class="cell"
														aria-label={`${row.cells[c] ? `${row.cells[c]}: ` : ''}put in ${where}`}
														onmousedown={keep}
														onclick={() => formula?.pick(r, c)}>{row.cells[c] ?? ''}</button
													>
												{:else}
													<input
														data-r={r}
														data-c={c}
														value={row.cells[c] ?? ''}
														aria-label={where}
														readonly={done}
														enterkeyhint="next"
														onfocus={() => (sel = { row: r, col: c })}
														oninput={(e) => setCell(r, c, e.currentTarget.value)}
														onkeydown={(e) => {
															if (e.key === 'Enter' && !composing(e)) {
																e.preventDefault();
																down(r, c);
															}
														}}
													/>
												{/if}
											</td>
										{/each}
									</tr>
								{/if}
							{/each}
						</tbody>
					</table>
				</div>
			{:else}
				{@const row = rows[sel.row]}
				<div class="form">
					<div class="stepper">
						<button
							type="button"
							class="btn small"
							disabled={dataRows.indexOf(sel.row) <= 0}
							onclick={() => step(-1)}><Icon name="chevronLeft" size={14} />Previous</button
						>
						<span class="where"
							>{hasHeader && sel.row === 0
								? 'Header'
								: `Row ${dataRows.indexOf(sel.row) + (hasHeader ? 0 : 1)} of ${dataRows.length - (hasHeader ? 1 : 0)}`}</span
						>
						<button
							type="button"
							class="btn small"
							onclick={() =>
								dataRows.indexOf(sel.row) >= dataRows.length - 1 ? down(sel.row, sel.col) : step(1)}
							>{dataRows.indexOf(sel.row) >= dataRows.length - 1 ? 'New row' : 'Next'}<Icon
								name="chevronRight"
								size={14}
							/></button
						>
					</div>
					{#if row && !row.rule}
						{#each { length: columns } as _, c (c)}
							{@const done = filled.has(`${sel.row},${c}`)}
							<label class="field">
								<span
									>{label(c)}{#if done}<i class="how">from a formula</i>{/if}</span
								>
								<input
									class="input"
									class:done
									data-c={c}
									value={row.cells[c] ?? ''}
									readonly={done}
									onfocus={() => (sel = { row: sel.row, col: c })}
									oninput={(e) => setCell(sel.row, c, e.currentTarget.value)}
								/>
							</label>
						{/each}
					{/if}
				</div>
			{/if}

			{#if stuck}
				<p class="notice warn">The formulas aren’t worked out. {stuck}.</p>
			{:else if problems.length}
				<ul class="notice warn problems">
					{#each problems.slice(0, 3) as p (p.formula.lhs)}
						<li><code>{p.formula.rhs}</code> isn’t worked out here. {p.why}.</li>
					{/each}
				</ul>
			{:else if stale && !writing}
				<p class="notice stale">
					<span>Some fields aren’t what their formulas give now.</span>
					<button type="button" class="btn small" onclick={work}>Work them out</button>
				</p>
			{/if}
			{#if error}<p class="notice warn" role="alert">{error}</p>{/if}
			<TabRefused />
			<footer hidden={!!writing}>
				<button type="button" class="btn" onclick={close}>Cancel</button>
				<button type="button" class="btn primary" onclick={save}>Save table</button>
			</footer>
		</div>
	{/if}
</dialog>

<style>
	.sheet {
		width: min(52rem, calc(100vw - 2rem));
		max-height: min(88dvh, 48rem);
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
		gap: 0.7rem;
		max-height: inherit;
		padding: 1rem 1.25rem 1.25rem;
	}
	header {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}
	h2 {
		flex: 1;
		margin: 0;
		font-size: 1.02rem;
	}
	.views {
		display: flex;
		padding: 2px;
		border: 1px solid var(--border);
		border-radius: 9px;
	}
	.views button {
		padding: 0.3rem 0.65rem;
		border: 0;
		border-radius: 7px;
		background: none;
		color: var(--text-muted);
		font-size: 0.82rem;
		font-weight: 600;
	}
	.views button[aria-checked='true'] {
		background: var(--accent-soft);
		color: var(--text);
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
	.tools {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.9rem;
	}
	.strip {
		display: contents;
	}
	.group {
		display: flex;
		align-items: center;
		gap: 0.15rem;
	}
	.what {
		margin-right: 0.25rem;
		color: var(--text-muted);
		font-size: 0.75rem;
		font-weight: 650;
		letter-spacing: 0.04em;
		text-transform: uppercase;
	}
	.group button {
		display: grid;
		place-items: center;
		width: 2.4rem;
		height: 2.4rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--surface);
		color: var(--text-2);
	}
	.group button:hover {
		background: var(--surface-2);
	}
	.header-toggle {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		font-size: 0.85rem;
	}
	/* Writing a formula takes the tools' place. */
	.tools[hidden],
	footer[hidden] {
		display: none;
	}
	.fx {
		display: flex;
		flex: 1;
		align-items: center;
		gap: 0.45rem;
		min-width: 0;
		max-width: 22rem;
		height: 2.4rem;
		padding: 0 0.75rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--surface);
		color: var(--text-2);
		font-size: 0.85rem;
		text-align: left;
	}
	.fx i::before {
		content: 'ƒ';
		color: var(--accent);
		font-family: var(--font-read);
		font-size: 1rem;
	}
	.fx span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.fx.on {
		background: var(--accent-soft);
		color: var(--text);
	}
	.fx.on span {
		font-family: var(--font-mono);
		font-size: 0.8rem;
	}
	.grid {
		min-height: 8rem;
		overflow: auto;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		overscroll-behavior: contain;
	}
	table {
		border-collapse: separate;
		border-spacing: 0;
	}
	td {
		padding: 0;
		border-right: 1px solid var(--border);
		border-bottom: 1px solid var(--border);
		background: var(--surface);
	}
	/* The first column stays in view while the grid scrolls sideways. */
	td:first-child {
		position: sticky;
		left: 0;
		z-index: 1;
		box-shadow: 1px 0 0 var(--border-strong);
	}
	tr.head td {
		background: var(--surface-2);
	}
	tr.head input {
		font-weight: 650;
	}
	tr.rule td {
		height: 3px;
		background: var(--border-strong);
	}
	td.done {
		background: color-mix(in srgb, var(--accent-soft) 45%, var(--surface));
	}
	td.done input {
		color: var(--text-2);
	}
	thead th {
		position: sticky;
		top: 0;
		z-index: 1;
		padding: 0;
		border-right: 1px solid var(--border);
		border-bottom: 1px solid var(--border);
		background: var(--surface-2);
	}
	thead th:first-child {
		left: 0;
		z-index: 2;
	}
	thead button {
		width: 100%;
		min-height: 2rem;
		border: 0;
		background: none;
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.78rem;
	}
	td.sel {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
	td .cell {
		overflow: hidden;
		text-align: left;
		text-overflow: ellipsis;
		white-space: pre;
	}
	td.done .cell {
		color: var(--text-2);
	}
	td input,
	td .cell {
		width: 9rem;
		min-width: 6rem;
		min-height: 2.4rem;
		padding: 0.55rem 0.6rem;
		border: 0;
		background: transparent;
		color: var(--text);
		font: inherit;
		font-size: 0.92rem;
		outline: none;
	}
	.form {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		overflow-y: auto;
	}
	.stepper {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.where {
		color: var(--text-muted);
		font-size: 0.85rem;
	}
	.field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.82rem;
		font-weight: 600;
	}
	.how {
		margin-left: 0.5rem;
		color: var(--text-muted);
		font-style: normal;
		font-weight: 400;
	}
	.input.done {
		background: color-mix(in srgb, var(--accent-soft) 45%, var(--surface));
	}
	.problems {
		display: grid;
		gap: 0.3rem;
		padding-left: 1rem;
		list-style: none;
	}
	.problems code {
		overflow-wrap: anywhere;
	}
	.stale {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
	}
	footer {
		display: flex;
		justify-content: flex-end;
		gap: 0.5rem;
	}
	@media (max-width: 720px) {
		.sheet {
			width: 100%;
			max-width: 100%;
			/* --kb and --vvh come from fitKeyboard: stay above the on-screen keyboard. */
			max-height: min(92dvh, calc(var(--vvh, 100dvh) - 0.75rem));
			margin: auto 0 var(--kb, 0px);
			border-radius: 20px 20px 0 0;
		}
		.body {
			padding: 0.9rem 1rem calc(1rem + env(safe-area-inset-bottom));
		}
		/* The formula on a line of its own, and the rest on one that scrolls. */
		.fx {
			flex: 1 0 100%;
			max-width: none;
			order: -1;
		}
		.strip {
			display: flex;
			align-items: center;
			gap: 0.9rem;
			margin: 0 -1rem;
			padding: 0 1rem;
			overflow-x: auto;
			scrollbar-width: none;
		}
		.strip > * {
			flex: none;
		}
		.grid {
			min-height: 7rem;
		}
		/* The keyboard is up: leave the room to the table. */
		.writing header {
			display: none;
		}
		td input,
		td .cell {
			width: 8rem;
		}
	}
</style>
