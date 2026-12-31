<script lang="ts">
	import {
		DEFAULT_CAPTURE_TEMPLATES,
		describeTarget,
		expandTemplate,
		shapeCapture,
		templatePrompts,
		type CaptureTemplate,
		type CaptureType,
	} from '$lib/org';
	import { nodePath } from '$lib/vault/layout';
	import { href } from '../router.svelte';
	import { app, localNow } from '../state.svelte';
	import Icon from './Icon.svelte';

	const clone = (list: CaptureTemplate[]): CaptureTemplate[] =>
		list.map((t) => ({ ...t, target: { ...t.target } }));

	let list = $state<CaptureTemplate[]>(clone(app.captureTemplates));
	let message = $state<string | null>(null);

	/** Templates open for editing: closed, the list says what each is and where it goes. */
	let open = $state<Set<string>>(new Set());
	function toggle(id: string) {
		const next = new Set(open);
		if (!next.delete(id)) next.add(id);
		open = next;
	}

	const TYPES: { value: CaptureType; label: string }[] = [
		{ value: 'entry', label: 'Heading (entry)' },
		{ value: 'item', label: 'List item' },
		{ value: 'checkitem', label: 'Checkbox' },
		{ value: 'plain', label: 'Plain text' },
	];

	/** Paths relative to the notes folder, for the file picker. */
	const files = $derived.by(() => {
		void app.rev;
		const root = app.layout.roamDir ? `${app.layout.roamDir}/` : '';
		return [...app.vault.files.keys()]
			.filter((p) => !app.isDaily(p))
			.map((p) => (root && p.startsWith(root) ? p.slice(root.length) : p))
			.sort();
	});

	const problems = $derived.by(() => {
		const out: string[] = [];
		const keys = new Set<string>();
		for (const t of list) {
			const label = t.name.trim() || 'A template';
			if (!t.name.trim()) out.push('Every template needs a name.');
			if (t.key.length !== 1) out.push(`${label}: the key is a single character.`);
			else if (keys.has(t.key)) out.push(`Two templates use the key “${t.key}”.`);
			keys.add(t.key);
			if (t.target.kind === 'file' && !/\.org$/i.test(t.target.path.trim()))
				out.push(`${label}: the file should be an .org file.`);
		}
		return [...new Set(out)];
	});
	const dirty = $derived(JSON.stringify(list) !== JSON.stringify(app.captureTemplates));

	function preview(t: CaptureTemplate): string {
		const values: Record<string, string> = {};
		for (const p of templatePrompts(t.template))
			values[p.id] =
				p.default ||
				(p.kind === 'date'
					? localNow().date
					: p.kind === 'datetime'
						? `${localNow().date}T${localNow().time}`
						: p.kind === 'tags'
							? 'tag'
							: p.label);
		return shapeCapture(
			expandTemplate(t.template, { now: localNow(), text: 'Your text', values }),
			t.type,
		);
	}

	function setTarget(t: CaptureTemplate, kind: string) {
		const heading = 'heading' in t.target ? t.target.heading : null;
		t.target =
			kind === 'node' || kind === 'inbox'
				? { kind }
				: kind === 'file'
					? { kind: 'file', path: '', heading }
					: { kind: 'daily', heading };
	}

	function add() {
		const used = new Set(list.map((t) => t.key));
		const key = [...'abcdefghijklmopqsuvwxyz'].find((k) => !used.has(k)) ?? '';
		const id = crypto.randomUUID();
		open = new Set(open).add(id);
		list.push({
			id,
			key,
			name: 'New template',
			type: 'entry',
			target: { kind: 'inbox' },
			template: '* TODO %?\n%U',
		});
	}
	function move(i: number, by: -1 | 1) {
		const j = i + by;
		if (j < 0 || j >= list.length) return;
		[list[i], list[j]] = [list[j]!, list[i]!];
	}

	/** The headings there are where a template files things, to choose from. */
	function headingsFor(t: CaptureTemplate): string[] {
		const path =
			t.target.kind === 'daily'
				? app.dailyPath(localNow().date)
				: t.target.kind === 'file'
					? nodePath(app.layout, t.target.path.trim())
					: '';
		return [...new Set(app.vault.file(path)?.index.headlines.map((h) => h.title))];
	}

	async function save() {
		if (problems.length || !app.mayEdit()) return;
		const trimmed = list.map((t) => ({
			...t,
			name: t.name.trim(),
			target:
				t.target.kind === 'node' || t.target.kind === 'inbox'
					? t.target
					: {
							...t.target,
							heading: t.target.heading?.trim() || null,
							...(t.target.kind === 'file' ? { path: t.target.path.trim() } : {}),
						},
		})) as CaptureTemplate[];
		await app.saveCaptureTemplates(trimmed);
		list = clone(app.captureTemplates);
		message = 'Capture templates saved';
		setTimeout(() => (message = null), 2500);
	}
	async function reset() {
		if (!app.mayEdit()) return;
		if (!confirm('Replace your capture templates with Mycelium’s defaults?')) return;
		await app.saveCaptureTemplates(null);
		list = clone(DEFAULT_CAPTURE_TEMPLATES);
	}
</script>

<p class="hint">
	Like <code>org-capture-templates</code>. The first is the home page's quick capture; all of them
	are on the capture sheet (swipe up on the search button<span class="keys"
		>, or <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Alt</kbd> + <kbd>C</kbd></span
	>).
</p>

<datalist id="cte-files"
	>{#each files as f (f)}<option value={f}></option>{/each}</datalist
>

<ol class="list">
	{#each list as t, i (t.id)}
		<li class="tpl">
			<button
				type="button"
				class="head"
				aria-expanded={open.has(t.id)}
				aria-controls={`tpl-${t.id}`}
				onclick={() => toggle(t.id)}
			>
				<kbd>{t.key || '?'}</kbd>
				<span class="sum"
					><span class="title">{t.name || 'Untitled'}</span><span class="where"
						>{TYPES.find((ty) => ty.value === t.type)?.label} → {describeTarget(
							app.captureTarget(t.target),
						)}</span
					></span
				>
				<span class="chev" class:up={open.has(t.id)}><Icon name="chevronDown" size={16} /></span>
			</button>
			<div class="body" id={`tpl-${t.id}`} hidden={!open.has(t.id)}>
				<div class="row">
					<label class="key"
						><span>Key</span><input bind:value={t.key} maxlength="1" autocapitalize="off" /></label
					>
					<label class="name"><span>Name</span><input bind:value={t.name} /></label>
					<div class="order">
						<button
							type="button"
							class="icon"
							aria-label={`Move ${t.name} up`}
							disabled={i === 0}
							onclick={() => move(i, -1)}><Icon name="chevronUp" size={14} /></button
						>
						<button
							type="button"
							class="icon"
							aria-label={`Move ${t.name} down`}
							disabled={i === list.length - 1}
							onclick={() => move(i, 1)}><Icon name="chevronDown" size={14} /></button
						>
						<button
							type="button"
							class="icon"
							aria-label={`Delete ${t.name}`}
							onclick={() => list.splice(i, 1)}><Icon name="trash" size={14} /></button
						>
					</div>
				</div>
				<div class="row">
					<label
						><span>Type</span>
						<select bind:value={t.type}>
							{#each TYPES as ty (ty.value)}<option value={ty.value}>{ty.label}</option>{/each}
						</select>
					</label>
					<label
						><span>Into</span>
						<select value={t.target.kind} onchange={(e) => setTarget(t, e.currentTarget.value)}>
							<option value="inbox">The inbox</option>
							<option value="daily">Today's daily note</option>
							<option value="file">A file, or a heading in it</option>
							<option value="node">A new note</option>
						</select>
					</label>
					{#if t.target.kind === 'file'}
						<label class="grow"
							><span>File (in your notes folder)</span><input
								bind:value={t.target.path}
								list="cte-files"
								autocapitalize="off"
							/></label
						>
					{/if}
					{#if t.target.kind === 'inbox'}
						<p class="hint at">
							Set in <a href={href.settings('tasks')}>Settings → Tasks</a>.
						</p>
					{:else if t.target.kind !== 'node'}
						<label class="grow"
							><span>Under heading</span><input
								value={t.target.heading ?? ''}
								placeholder="(top level)"
								list={`cte-heads-${t.id}`}
								oninput={(e) => {
									if ('heading' in t.target) t.target.heading = e.currentTarget.value;
								}}
							/><datalist id={`cte-heads-${t.id}`}
								>{#each headingsFor(t) as h (h)}<option value={h}></option>{/each}</datalist
							></label
						>
					{/if}
				</div>
				<label class="template"
					><span>Template</span><textarea
						bind:value={t.template}
						rows={Math.min(6, t.template.split('\n').length + 1)}
						spellcheck="false"
						autocapitalize="off"></textarea></label
				>
				<details class="escapes">
					<summary>What can go in a template</summary>
					<dl>
						<dt><code>%?</code></dt>
						<dd>your text</dd>
						<dt><code>%U %u %T %t</code></dt>
						<dd>now, as a timestamp (with or without time; inactive or active)</dd>
						<dt><code>%&lt;%H:%M&gt;</code></dt>
						<dd>now, in a format of your own</dd>
						<dt><code>%^&#123;Prompt&#125;</code></dt>
						<dd>asks for some text</dd>
						<dt><code>%^&#123;Pick|a|b&#125;</code></dt>
						<dd>asks you to choose</dd>
						<dt><code>%^t %^T</code></dt>
						<dd>asks for a date, or a date and time</dd>
						<dt><code>%^g</code></dt>
						<dd>asks for tags</dd>
						<dt><code>%a</code></dt>
						<dd>a link to the open note</dd>
					</dl>
				</details>
				{#if t.type === 'entry' && t.target.kind !== 'node'}
					<label class="check"
						><input
							type="checkbox"
							checked={!!t.parse}
							onchange={(e) => (t.parse = e.currentTarget.checked)}
						/> Understand dates, times, repeats, #tags, !priority and ~effort in the text</label
					>
					<label class="check"
						><input
							type="checkbox"
							checked={!!t.prepend}
							onchange={(e) => (t.prepend = e.currentTarget.checked)}
						/> Add as the first entry instead of the last</label
					>
				{/if}
				<div class="preview">
					<span>Preview · into {describeTarget(app.captureTarget(t.target))}</span>
					<pre>{preview(t)}</pre>
				</div>
			</div>
		</li>
	{/each}
</ol>

{#if problems.length}
	<ul class="problems" role="alert">
		{#each problems as p (p)}<li>{p}</li>{/each}
	</ul>
{/if}

<div class="actions">
	<button type="button" class="btn small" onclick={add}
		><Icon name="plus" size={14} />Add template</button
	>
	<span class="spacer"></span>
	<button type="button" class="btn small" onclick={reset}>Reset to defaults</button>
	<button
		type="button"
		class="btn small primary"
		disabled={!dirty || problems.length > 0}
		onclick={save}>Save templates</button
	>
</div>
<p class="saved" role="status" aria-live="polite">{message ?? ''}</p>

<style>
	.hint {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.82rem;
		line-height: 1.6;
	}
	code,
	kbd {
		font-family: var(--font-mono);
		font-size: 0.78rem;
	}
	.list {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.tpl {
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
	}
	.head {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		width: 100%;
		min-height: 3.4rem;
		padding: 0.5rem 0.9rem;
		border: 0;
		border-radius: inherit;
		background: none;
		color: var(--text);
		text-align: left;
	}
	.head:hover {
		background: var(--surface-2);
	}
	.head kbd {
		flex: none;
		min-width: 1.7rem;
		text-align: center;
	}
	.sum {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}
	.title {
		font-size: 0.92rem;
		font-weight: 600;
	}
	.where {
		overflow: hidden;
		color: var(--text-muted);
		font-size: 0.78rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.chev {
		display: grid;
		color: var(--text-muted);
	}
	.chev.up {
		transform: rotate(180deg);
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: 0.8rem;
		padding: 0.4rem 0.9rem 0.9rem;
	}
	.body[hidden] {
		display: none;
	}
	.escapes {
		color: var(--text-muted);
		font-size: 0.8rem;
	}
	.escapes summary {
		cursor: pointer;
	}
	.escapes dl {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.25rem 0.9rem;
		margin: 0.5rem 0 0;
	}
	.escapes dd {
		margin: 0;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: flex-end;
		gap: 0.5rem;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		color: var(--text-muted);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.grow,
	.name {
		flex: 1 1 min(10rem, 100%);
		min-width: 0;
	}
	.grow input,
	.name input,
	select {
		width: 100%;
		min-width: 0;
	}
	label {
		max-width: 100%;
	}
	.key input {
		width: 2.6rem;
		text-align: center;
		font-family: var(--font-mono);
	}
	input,
	select,
	textarea {
		min-height: 2.2rem;
		padding: 0.35rem 0.55rem;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		background: var(--bg);
		color: var(--text);
		font: inherit;
		font-size: 0.88rem;
		font-weight: 400;
	}
	textarea {
		font-family: var(--font-mono);
		font-size: 0.82rem;
		resize: vertical;
	}
	.order {
		display: flex;
		gap: 0.15rem;
		margin-left: auto;
	}
	.icon {
		display: grid;
		place-items: center;
		width: 2.2rem;
		height: 2.2rem;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--text-muted);
	}
	.icon:hover:not(:disabled) {
		background: var(--surface-2);
	}
	.icon:disabled {
		opacity: 0.35;
	}
	.check {
		flex-direction: row;
		align-items: center;
		gap: 0.45rem;
		font-size: 0.82rem;
		font-weight: 500;
	}
	.check input {
		min-height: 0;
		accent-color: var(--accent);
	}
	.preview span {
		color: var(--text-faint);
		font-size: 0.72rem;
	}
	.preview pre {
		margin: 0.25rem 0 0;
		padding: 0.5rem 0.7rem;
		overflow-x: auto;
		border-radius: 8px;
		background: var(--surface-2);
		font-family: var(--font-mono);
		font-size: 0.78rem;
		white-space: pre-wrap;
	}
	.problems {
		margin: 0;
		padding-left: 1.2rem;
		color: var(--danger);
		font-size: 0.84rem;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
	}
	.spacer {
		flex: 1;
	}
	@media (max-width: 640px) {
		.actions {
			display: grid;
			grid-template-columns: 1fr 1fr;
		}
		.actions .spacer {
			display: none;
		}
		.actions .primary {
			grid-column: 1 / -1;
		}
		.actions .btn {
			justify-content: center;
		}
	}
	.saved:empty {
		display: none;
	}
	@media (pointer: coarse) {
		.keys {
			display: none;
		}
	}
	.saved {
		margin: 0;
		color: var(--accent);
		font-size: 0.84rem;
		font-weight: 600;
	}
</style>
