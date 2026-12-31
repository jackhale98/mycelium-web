<script lang="ts">
	import { href } from '../router.svelte';
	import { app } from '../state.svelte';
	import Icon from './Icon.svelte';

	const busy = $derived(app.sync.kind === 'busy');
	const dbx = $derived(app.cloudSync);
	const serviceName = $derived(app.cloud?.service.name ?? '');
	const dbxLabel = $derived(
		dbx.state === 'syncing'
			? 'Syncing…'
			: dbx.conflicts
				? `${dbx.conflicts} to resolve`
				: dbx.state === 'offline'
					? 'Offline'
					: dbx.state === 'error'
						? 'Not synced'
						: dbx.pending
							? `${dbx.pending} to upload`
							: 'Synced',
	);
</script>

{#if app.cloud}
	<div class="git">
		<a class="branch" href={href.changes()} title={dbx.message ?? `${serviceName} sync`}>
			<Icon name="cloud" size={14} /><span class="name">{app.cloud.record.name}</span>
		</a>
		<span
			class="counts"
			class:warn={dbx.state === 'error' || !!dbx.conflicts}
			role="status"
			aria-live="polite">{dbxLabel}</span
		>
		<button
			type="button"
			class="icon-btn"
			aria-label={`Sync with ${serviceName} now`}
			title="Sync now"
			disabled={dbx.state === 'syncing'}
			onclick={() => app.syncCloud()}><Icon name="sync" size={15} /></button
		>
	</div>
{:else if app.folder}
	<div class="git">
		<span class="branch"
			><Icon name="folder" size={14} /><span class="name">{app.folder.record.name}</span></span
		>
		<span class="counts">saved to disk</span>
	</div>
{:else}
	<div class="git">
		<a class="branch" href={href.changes()} title="Review changes, switch branch">
			<Icon name="branch" size={14} /><span class="name">{app.git.branch}</span>
		</a>
		{#if app.git.hasRemote}
			<span class="counts" role="status" aria-live="polite">
				{#if app.sync.kind === 'busy'}{app.sync.phase}…{:else}
					{#if app.git.behind}<span title="Commits to pull"
							>↓{app.git.behind}<span class="sr-only"> to pull</span></span
						>{/if}
					{#if app.git.ahead}<span title="Commits to push"
							>↑{app.git.ahead}<span class="sr-only"> to push</span></span
						>{/if}
				{/if}
			</span>
			<button
				type="button"
				class="icon-btn"
				class:ready={app.git.ahead + app.git.behind > 0}
				aria-label="Sync with origin"
				title="Sync: pull, then push your commits"
				disabled={busy}
				onclick={() => app.syncRemote()}><Icon name="sync" size={15} /></button
			>
		{:else}
			<span class="counts">on this device</span>
		{/if}
	</div>
{/if}

<style>
	.counts.warn {
		color: var(--warn, #b45309);
	}
	.git {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		min-width: 0;
	}
	.branch {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		min-width: 0;
		padding: 0.3rem 0.45rem;
		border-radius: 7px;
		color: var(--text-2);
		font-family: var(--font-mono);
		font-size: 0.74rem;
		text-decoration: none;
	}
	.branch:hover {
		background: var(--surface-2);
		color: var(--text);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.counts {
		display: flex;
		gap: 0.35rem;
		margin-left: auto;
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.72rem;
		white-space: nowrap;
	}
	.icon-btn {
		display: grid;
		place-items: center;
		width: 1.85rem;
		height: 1.85rem;
		border: 1px solid var(--border);
		border-radius: 7px;
		background: var(--surface);
		color: var(--text-2);
	}
	.icon-btn:hover:not(:disabled) {
		border-color: var(--accent);
		color: var(--accent);
	}
	.icon-btn.ready {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent, #fff);
	}
	.icon-btn:disabled {
		opacity: 0.5;
	}
	@media (max-width: 960px) {
		.branch {
			min-height: 2.75rem;
			font-size: 0.84rem;
		}
		.counts {
			font-size: 0.8rem;
		}
		.icon-btn {
			width: 2.75rem;
			height: 2.75rem;
		}
	}
</style>
