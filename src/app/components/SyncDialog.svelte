<script lang="ts">
	// Conflicts from a pull or a cloud sync: each place both sides changed is
	// shown with both versions, and gets a choice of its own. Nothing is chosen
	// beforehand, so nothing is dropped without having been looked at.
	import { diffLines, type DiffLine } from '$lib/git/diff';
	import { bothSides, takeChoices, type HunkChoice, type Resolution } from '$lib/git/merge';
	import type { FileConflict } from '$lib/git/repo';
	import { app } from '../state.svelte';

	type Pick = 'ours' | 'theirs' | 'both' | 'edit';
	interface Place {
		/** The two versions are part of it: other versions, a new choice. */
		key: string;
		/** The org heading it's under. */
		under: string | null;
		ours: string;
		theirs: string;
	}

	let dialog: HTMLDialogElement | undefined = $state();
	/** Kept when the dialog is closed to decide later. */
	let picks = $state<Record<string, Pick>>({});
	let written = $state<Record<string, string>>({});

	const conflicts = $derived(app.sync.kind === 'conflict' ? app.sync.conflicts : []);
	const open = $derived(app.sync.kind === 'conflict');
	const files = $derived(
		conflicts.map((file) => ({
			file,
			title: app.vault.file(file.path)?.index.title ?? file.path.split('/').pop()!,
			places: placesOf(file),
			changed: file.gone && file.kept !== undefined ? changedLines(file.base, file.kept) : [],
		})),
	);
	const keys = $derived(files.flatMap((f) => f.places.map((p) => p.key)));
	const decided = $derived(keys.filter((k) => picks[k]).length);

	const cloud = $derived(app.cloud?.service.name ?? null);
	const mine = $derived(cloud ? 'This device' : 'Yours');
	const other = $derived(cloud ?? 'From origin');

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) dialog.showModal();
		else if (!open && dialog.open) dialog.close();
	});

	function placesOf(file: FileConflict): Place[] {
		// Kept or not, or one of two pictures: a single choice for the file.
		if (file.gone || file.binary)
			return [
				{
					key: `${file.path}\n${file.ours}\n${file.theirs}`,
					under: null,
					ours: file.ours,
					theirs: file.theirs,
				},
			];
		let under: string | null = null;
		const places: Place[] = [];
		file.hunks.forEach(({ ok, conflict }, i) => {
			if (conflict) {
				const { ours, theirs } = conflict;
				places.push({ key: `${file.path}\n${i}\n${ours}\n${theirs}`, under, ours, theirs });
			}
			const headings = (ok ?? conflict!.ours).match(/^\*+[ \t]+.*$/gm);
			if (headings) under = headings.at(-1)!.replace(/^\*+[ \t]+/, '');
		});
		return places;
	}

	function changedLines(before: string, after: string): DiffLine[] {
		return diffLines(before, after, 0)
			.flatMap((h) => h.lines)
			.filter((l) => l.kind !== 'context');
	}

	function choose(place: Place, pick: Pick) {
		if (pick === 'edit') {
			const was = picks[place.key];
			written[place.key] ??=
				was === 'ours' || was === 'theirs' ? place[was] : bothSides({ ...place, base: '' });
		}
		picks[place.key] = pick;
	}

	function chooseAll(side: 'ours' | 'theirs') {
		for (const key of keys) picks[key] = side;
	}

	function resolve() {
		if (decided < keys.length) return;
		const resolutions = new Map<string, Resolution>(
			files.map(({ file, places }) => {
				const { path, ours, theirs } = file;
				const first = picks[places[0]!.key];
				if (file.gone || file.binary)
					return [path, { pick: first === 'theirs' ? 'theirs' : 'ours', ours, theirs }];
				const choices = places.map(({ key }): HunkChoice => {
					const pick = picks[key]!;
					return pick === 'edit' ? { text: written[key] ?? '' } : pick;
				});
				return [path, { text: takeChoices(file.hunks, choices), ours, theirs }];
			}),
		);
		void app.settleConflicts(resolutions);
	}

	const trim = (s: string) => (s.endsWith('\n') ? s.slice(0, -1) : s);
</script>

{#snippet option(place: Place, pick: Pick, label: string)}
	<button
		type="button"
		role="radio"
		aria-checked={picks[place.key] === pick}
		onclick={() => choose(place, pick)}>{label}</button
	>
{/snippet}

{#snippet version(place: Place, side: 'ours' | 'theirs', who: string)}
	{@const pick = picks[place.key]}
	<div class="side" class:chosen={pick === side || pick === 'both'} class:left={!!pick}>
		<span class="who">{who}</span>
		{#if place[side].trim()}
			<pre>{trim(place[side])}</pre>
		{:else}
			<p class="none">{place[side] ? 'Only a blank line' : 'These lines were deleted'}</p>
		{/if}
	</div>
{/snippet}

<dialog
	bind:this={dialog}
	class="conflicts"
	aria-labelledby="conflict-title"
	onclose={() => app.dismissSync()}
>
	<header>
		<h2 id="conflict-title">Choose what to keep</h2>
		<p>
			{files.length === 1 ? 'One file was' : `${files.length} files were`} changed here and
			{cloud ? `in ${cloud}` : 'on origin'} in the same place. Everything else fits together by itself.
		</p>
		{#if keys.length > 2}
			<div class="all">
				<button type="button" class="btn small" onclick={() => chooseAll('ours')}
					>Keep all of yours</button
				>
				<button type="button" class="btn small" onclick={() => chooseAll('theirs')}
					>Use all of theirs</button
				>
			</div>
		{/if}
	</header>
	<div class="files">
		{#each files as { file, title, places, changed } (file.path)}
			<section class="file" aria-label={title}>
				<h3>{title}<span class="path">{file.path}</span></h3>
				{#each places as place, i (place.key)}
					<div class="place">
						{#if file.gone}
							<p class="what">
								{file.gone === 'theirs'
									? `Deleted ${cloud ? `in ${cloud}` : 'on origin'}, and changed here:`
									: `Deleted here, and changed ${cloud ? `in ${cloud}` : 'on origin'}:`}
							</p>
							{#if changed.length}
								<pre class="changed">{#each changed.slice(0, 40) as l, n (n)}<span class={l.kind}
											>{l.kind === 'add' ? '+' : '−'} {l.text}
</span>{/each}{#if changed.length > 40}<span>… and {changed.length - 40} more lines</span
										>{/if}</pre>
							{/if}
							<div class="segmented" role="radiogroup" aria-label={`Keep ${title}, or delete it`}>
								{@render option(place, file.gone === 'theirs' ? 'ours' : 'theirs', 'Keep the file')}
								{@render option(place, file.gone, 'Delete it')}
							</div>
						{:else if file.binary}
							<p class="what">This isn’t a text file, so one of the two is kept whole.</p>
							<div class="segmented" role="radiogroup" aria-label={`Version of ${title} to keep`}>
								{@render option(place, 'ours', 'Keep yours')}
								{@render option(place, 'theirs', 'Use theirs')}
							</div>
						{:else}
							{#if place.under || places.length > 1}
								<p class="what">
									{places.length > 1 ? `${i + 1} of ${places.length}` : ''}{places.length > 1 &&
									place.under
										? ' · '
										: ''}{place.under ? `Under “${place.under}”` : ''}
								</p>
							{/if}
							<div class="hunk">
								{@render version(place, 'ours', mine)}
								{@render version(place, 'theirs', other)}
							</div>
							<div
								class="segmented"
								role="radiogroup"
								aria-label={`What to keep in ${title}${places.length > 1 ? `, ${i + 1} of ${places.length}` : ''}`}
							>
								{@render option(place, 'ours', 'Keep yours')}
								{@render option(place, 'theirs', 'Use theirs')}
								{@render option(place, 'both', 'Keep both')}
								{@render option(place, 'edit', 'Edit')}
							</div>
							{#if picks[place.key] === 'edit'}
								<textarea
									class="input"
									aria-label="Text to keep"
									rows={Math.min(12, (written[place.key] ?? '').split('\n').length + 1)}
									spellcheck="false"
									autocapitalize="off"
									bind:value={written[place.key]}></textarea>
							{/if}
						{/if}
					</div>
				{/each}
			</section>
		{/each}
	</div>
	<footer>
		<span class="tally" role="status">{decided} of {keys.length} decided</span>
		<button type="button" class="btn" onclick={() => app.dismissSync()}>Decide later</button>
		<button type="button" class="btn primary" disabled={decided < keys.length} onclick={resolve}
			>Merge</button
		>
	</footer>
</dialog>

<style>
	.conflicts {
		width: min(52rem, calc(100vw - 2rem));
		max-height: calc(100dvh - 3rem);
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 16px;
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow-lg);
	}
	.conflicts[open] {
		display: flex;
		flex-direction: column;
	}
	.conflicts::backdrop {
		background: rgb(20 18 12 / 0.4);
		backdrop-filter: blur(3px);
	}
	header {
		padding: 1.4rem 1.5rem 1rem;
		border-bottom: 1px solid var(--border);
	}
	h2 {
		margin: 0 0 0.4rem;
		font-family: var(--font-read);
		font-size: 1.45rem;
		font-weight: 600;
	}
	header p {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.9rem;
	}
	.all {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		margin-top: 0.8rem;
	}
	.files {
		flex: 1;
		overflow-y: auto;
		overscroll-behavior: contain;
		padding: 1.1rem 1.5rem;
	}
	.file + .file {
		margin-top: 1.6rem;
		padding-top: 1.4rem;
		border-top: 1px solid var(--border);
	}
	h3 {
		margin: 0 0 0.8rem;
		font-size: 1rem;
		font-weight: 650;
	}
	.path {
		display: block;
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.74rem;
		font-weight: 400;
		overflow-wrap: anywhere;
	}
	.place + .place {
		margin-top: 1.4rem;
	}
	.what {
		margin: 0 0 0.5rem;
		color: var(--text-2);
		font-size: 0.85rem;
	}
	.hunk {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 0.6rem;
		margin-bottom: 0.7rem;
	}
	.side {
		min-width: 0;
		border: 1.5px solid var(--border);
		border-radius: var(--radius);
		overflow: hidden;
	}
	/* Chosen between: what stays stands out, what goes steps back. */
	.side.left {
		border-style: dashed;
		color: var(--text-muted);
	}
	.side.chosen {
		border-color: var(--accent);
		border-style: solid;
		color: var(--text);
	}
	.who {
		display: block;
		padding: 0.35rem 0.7rem;
		background: var(--surface-2);
		color: var(--text-muted);
		font-size: 0.76rem;
		font-weight: 650;
	}
	.none {
		margin: 0;
		padding: 0.6rem 0.7rem;
		color: var(--text-muted);
		font-size: 0.82rem;
		font-style: italic;
	}
	pre {
		margin: 0;
		padding: 0.6rem 0.7rem;
		max-height: 18rem;
		overflow: auto;
		font-family: var(--font-mono);
		font-size: 0.8rem;
		line-height: 1.55;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	.changed {
		margin-bottom: 0.7rem;
		border: 1.5px solid var(--border);
		border-radius: var(--radius);
	}
	.changed span {
		display: block;
	}
	.changed .add {
		background: color-mix(in oklab, var(--accent) 13%, transparent);
	}
	.changed .remove {
		background: color-mix(in oklab, var(--danger) 13%, transparent);
	}
	textarea {
		height: auto;
		margin-top: 0.7rem;
		padding: 0.6rem 0.8rem;
		font-family: var(--font-mono);
		font-size: 0.85rem;
		line-height: 1.5;
		resize: vertical;
	}
	footer {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.6rem;
		padding: 0.9rem 1.5rem;
		border-top: 1px solid var(--border);
		background: var(--surface-2);
	}
	.tally {
		margin-right: auto;
		color: var(--text-muted);
		font-size: 0.85rem;
	}
	/* On a phone it takes the whole screen, and the choices are as wide as it. */
	@media (max-width: 640px) {
		.conflicts {
			width: 100vw;
			max-width: none;
			height: 100dvh;
			max-height: none;
			margin: 0;
			border: 0;
			border-radius: 0;
		}
		header {
			padding: calc(1rem + env(safe-area-inset-top)) 1rem 0.8rem;
		}
		h2 {
			font-size: 1.3rem;
		}
		.files {
			padding: 1rem;
		}
		.hunk {
			grid-template-columns: 1fr;
		}
		.segmented {
			display: grid;
			grid-template-columns: 1fr 1fr;
		}
		.segmented button {
			justify-content: center;
			height: 2.75rem;
		}
		footer {
			flex-wrap: wrap;
			padding: 0.7rem 1rem calc(0.8rem + env(safe-area-inset-bottom));
		}
		.tally {
			width: 100%;
		}
		footer .btn {
			flex: 1;
			height: 2.75rem;
		}
	}
</style>
