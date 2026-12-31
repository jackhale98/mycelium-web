<script lang="ts">
	/** The menu's favorites: links, and (after "Edit") their order and what's in them. */
	import { app } from '../state.svelte';
	import { parseHash, router } from '../router.svelte';
	import Icon from './Icon.svelte';

	let editing = $state(false);
	const list = $derived(app.favorites);
	const shown = $derived(editing ? list : list.filter((f) => f.href));
	const isHere = (hash: string | undefined) => {
		const [to, now] = [parseHash(hash ?? ''), router.route];
		return (
			(to.name === 'node' && now.name === 'node' && to.id === now.id) ||
			(to.name === 'file' && now.name === 'file' && to.path === now.path)
		);
	};
	$effect(() => {
		if (!list.length) editing = false;
	});
</script>

{#if list.length}
	<section class="favorites" aria-labelledby="fav-h">
		<div class="head">
			<h2 id="fav-h">Favorites</h2>
			<button type="button" aria-pressed={editing} onclick={() => (editing = !editing)}
				>{editing ? 'Done' : 'Edit'}<span class="sr-only"> favorites</span></button
			>
		</div>
		<ul>
			{#each shown as fav, i (fav.key)}
				<li class:editing>
					{#if editing}
						<span class="title" class:gone={!fav.href}
							>{fav.title}{#if !fav.href}<small>Not in these files now</small>{/if}</span
						>
						<button
							type="button"
							class="act"
							aria-label={`Move ${fav.title} up`}
							disabled={i === 0}
							onclick={() => app.moveFavorite(fav.key, -1)}
							><Icon name="arrowUp" size={15} /></button
						>
						<button
							type="button"
							class="act"
							aria-label={`Move ${fav.title} down`}
							disabled={i === shown.length - 1}
							onclick={() => app.moveFavorite(fav.key, 1)}
							><Icon name="arrowDown" size={15} /></button
						>
						<button
							type="button"
							class="act"
							aria-label={`Remove ${fav.title} from favorites`}
							onclick={() => app.removeFavorite(fav.key)}><Icon name="close" size={15} /></button
						>
					{:else}
						<a href={fav.href} aria-current={isHere(fav.href) ? 'page' : undefined}
							><Icon name="star" size={13} /><span class="title">{fav.title}</span></a
						>
					{/if}
				</li>
			{:else}
				<li class="none">None of them are in these files now.</li>
			{/each}
		</ul>
	</section>
{/if}

<style>
	.favorites {
		margin-bottom: 0.9rem;
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 0.35rem 0 0.6rem;
	}
	h2 {
		margin: 0;
		color: var(--text-faint);
		font-size: 0.7rem;
		font-weight: 650;
		letter-spacing: 0.07em;
		text-transform: uppercase;
	}
	.head button {
		padding: 0.15rem 0.35rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
		font-size: 0.75rem;
		font-weight: 600;
	}
	.head button:hover {
		background: var(--surface-2);
		color: var(--text);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	a,
	li.editing {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.32rem 0.6rem;
		border-radius: 8px;
		color: var(--text-2);
		font-size: 0.84rem;
		font-weight: 500;
		text-decoration: none;
	}
	li.editing {
		gap: 0;
		padding-right: 0;
		padding-block: 0.1rem;
	}
	a :global(svg) {
		flex: none;
		fill: currentcolor;
		color: var(--todo);
	}
	a:hover {
		background: var(--surface-2);
		color: var(--text);
	}
	a[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent-strong);
		font-weight: 600;
	}
	.title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.gone {
		color: var(--text-muted);
	}
	small {
		display: block;
		font-size: 0.72rem;
	}
	.none {
		padding: 0.3rem 0.6rem;
		color: var(--text-muted);
		font-size: 0.8rem;
	}
	.act {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.75rem;
		height: 1.75rem;
		border: 0;
		border-radius: 7px;
		background: none;
		color: var(--text-muted);
	}
	.act:hover:not(:disabled) {
		background: var(--surface-2);
		color: var(--text);
	}
	.act:disabled {
		opacity: 0.35;
	}
	@media (max-width: 960px) {
		a {
			min-height: 2.75rem;
			font-size: 0.95rem;
		}
		li.editing {
			font-size: 0.95rem;
		}
		.head {
			padding-right: 0;
		}
		.head button {
			min-width: 2.75rem;
			min-height: 2.75rem;
			font-size: 0.85rem;
		}
		.act {
			width: 2.75rem;
			height: 2.75rem;
		}
	}
</style>
