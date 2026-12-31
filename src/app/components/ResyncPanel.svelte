<script lang="ts">
	// Settings → Vault: build the notes database afresh when links, search or
	// the graph look wrong, and say what in the notes themselves is behind it.
	import { app, type Resynced } from '../state.svelte';
	import { href } from '../router.svelte';
	import Icon from './Icon.svelte';

	const MOST = 50;
	let running = $state(false);
	let phase = $state('');
	let result = $state<Resynced | null>(null);

	async function run() {
		if (running || app.sync.kind === 'busy') return;
		running = true;
		result = null;
		try {
			result = await app.resync((p) => {
				phase = p.ratio === null ? p.phase : `${p.phase} · ${Math.round(p.ratio * 100)}%`;
			});
		} finally {
			running = false;
			phase = '';
		}
	}

	/** What's wrong in the notes themselves, as they're put right. */
	const check = $derived.by(() => {
		void app.rev;
		return result && app.vault.check();
	});

	const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
</script>

<section class="panel stack" aria-labelledby="resync-h">
	<h2 id="resync-h">Notes database</h2>
	<p class="hint">
		Links, backlinks, the graph, search and the agenda come from an index of your notes. If
		something there looks wrong, build it again from your files. Your notes and unsaved changes stay
		as they are.
	</p>
	<div class="row">
		<button type="button" class="btn" disabled={running || app.sync.kind === 'busy'} onclick={run}
			><Icon name="repeat" size={15} />{running ? 'Resyncing…' : 'Resync database'}</button
		>
	</div>
	<div class="result" role="status" aria-live="polite">
		{#if running}
			<p class="hint">{phase}</p>
		{:else if result && check}
			<p class="done">
				<Icon name="check" size={15} />
				<span
					>Read {count(result.notes, 'note')} and {count(result.links, 'link')} between them.</span
				>
			</p>
			{#if result.restored.length}
				<p>{count(result.restored.length, 'file was', 'files were')} out of date and put right.</p>
			{/if}
			{#if result.edited.length}
				<p>
					{count(result.edited.length, 'file has', 'files have')} changes that weren’t listed before.
					<a href={href.changes()}>See Changes</a>
				</p>
			{/if}
			{#if check.duplicates.length}
				<details>
					<summary>{count(check.duplicates.length, 'ID is', 'IDs are')} used more than once</summary
					>
					<p class="hint">Links open only the first note. Give the others an ID of their own.</p>
					<ul>
						{#each check.duplicates.slice(0, MOST) as nodes (nodes[0]!.id)}
							{#each nodes as n, i (i)}
								<li>
									<a href={app.nodeHref(n)}>{n.title}</a> <code>{n.file}</code>
									{#if i}<button type="button" class="btn small" onclick={() => app.renewId(n)}
											>New ID<span class="sr-only"> for {n.title}</span></button
										>{/if}
								</li>
							{/each}
						{/each}
					</ul>
				</details>
			{/if}
			{#if check.broken.length}
				<details>
					<summary
						>{count(check.broken.length, 'link leads', 'links lead')} to notes that aren’t here</summary
					>
					<ul>
						{#each check.broken.slice(0, MOST) as l, i (i)}
							<li>
								<a href={app.nodeHref(l.from)}>{l.from.title}</a> → {l.description ?? l.dest}
							</li>
						{/each}
						{#if check.broken.length > MOST}<li>and {check.broken.length - MOST} more</li>{/if}
					</ul>
				</details>
			{/if}
		{/if}
	</div>
</section>

<style>
	.result {
		display: grid;
		gap: 0.5rem;
		font-size: 0.88rem;
	}
	.result:empty {
		display: none;
	}
	p {
		margin: 0;
	}
	.done {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		font-weight: 600;
	}
	.done :global(svg) {
		flex: none;
		align-self: center;
		color: var(--accent);
	}
	.hint {
		color: var(--text-muted);
		font-size: 0.82rem;
	}
	summary {
		padding: 0.35rem 0;
		cursor: pointer;
	}
	ul {
		margin: 0.35rem 0 0;
		padding-left: 1.1rem;
	}
	li {
		margin: 0.3rem 0;
		overflow-wrap: anywhere;
	}
	a {
		color: var(--link);
	}
	code {
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.78em;
	}
	@media (pointer: coarse) {
		summary {
			padding: 0.7rem 0;
		}
	}
</style>
