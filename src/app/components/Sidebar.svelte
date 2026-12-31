<script lang="ts">
	import { serviceLabel } from '$lib/sync/services';
	import { PROVIDERS } from '$lib/git/providers';
	import { lightDismiss } from '../actions/light-dismiss';
	import { href, router } from '../router.svelte';
	import { app, TEXT_SIZES, type ThemeChoice } from '../state.svelte';
	import { todayDate } from '../today.svelte';
	import { modKey } from '../util';
	import Icon, { type IconName } from './Icon.svelte';
	import Logo from './Logo.svelte';
	import Favorites from './Favorites.svelte';
	import GitControl from './GitControl.svelte';

	const today = $derived(todayDate());
	let sizeButton: HTMLButtonElement | undefined = $state();
	const route = $derived(router.route);

	const nav = $derived<
		{
			label: string;
			icon: IconName;
			href: string;
			match: (r: typeof route) => boolean;
			/** On phones it's in the bottom bar, right below this menu. */
			inBar?: boolean;
			/** The first of a group, set a little apart. */
			apart?: boolean;
			count?: number;
		}[]
	>([
		{
			label: 'Home',
			icon: 'home',
			href: href.home(),
			match: (r) => r.name === 'home',
			inBar: true,
		},
		{
			label: 'Today',
			icon: 'calendar',
			href: href.daily(today),
			match: (r) => r.name === 'daily',
			inBar: true,
		},
		{
			label: 'Agenda',
			icon: 'agenda',
			href: href.agenda(),
			match: (r) => r.name === 'agenda',
			inBar: true,
		},
		{
			label: 'Inbox',
			icon: 'inbox',
			href: href.triage(),
			match: (r) => r.name === 'triage',
			count: app.inbox.length,
		},
		{
			label: 'Dailies',
			icon: 'notes',
			href: href.dailies(),
			match: (r) => r.name === 'dailies',
			apart: true,
		},
		{ label: 'Graph', icon: 'graph', href: href.graph(), match: (r) => r.name === 'graph' },
		{ label: 'Tags', icon: 'tag', href: href.tags(), match: (r) => r.name === 'tags' },
		{ label: 'Search', icon: 'search', href: href.search(), match: (r) => r.name === 'search' },
		// (A folder's files are committed and synced outside the app.)
		...(app.folder
			? []
			: [
					{
						label: app.cloud ? 'Sync' : 'Changes',
						icon: app.cloud ? ('cloud' as const) : ('commit' as const),
						href: href.changes(),
						match: (r: typeof route) => r.name === 'changes',
						count: app.cloud ? app.cloudSync.pending : app.git.changes.length,
						apart: true,
					},
				]),
	]);

	const notes = $derived.by(() => {
		void app.rev;
		return [...app.vault.nodes.values()]
			.filter((n) => n.level === 0 && !app.isDaily(n.file))
			.sort((a, b) => a.title.localeCompare(b.title));
	});

	const themes: { value: ThemeChoice; icon: IconName; label: string }[] = [
		{ value: 'light', icon: 'sun', label: 'Light' },
		{ value: 'system', icon: 'monitor', label: 'System' },
		{ value: 'dark', icon: 'moon', label: 'Dark' },
	];

	const current = $derived(route.name === 'node' ? route.id : null);
</script>

<div class="sidebar">
	<div class="brand">
		<Logo size={28} />
		<span class="name">Mycelium</span>
		<button
			type="button"
			class="close"
			aria-label="Close menu"
			onclick={() => (app.navOpen = false)}><Icon name="close" size={18} /></button
		>
	</div>

	<a class="vault" href={href.vaults()} title="Switch vault">
		<span class="vault-icon"
			><Icon
				name={app.demo ? 'zap' : app.cloud ? 'cloud' : app.folder ? 'folder' : 'git'}
				size={15}
			/></span
		>
		<span class="vault-text">
			<span class="vault-name" title={app.activeVault?.name}
				>{app.activeVault?.name.split('/').pop() ?? 'Demo vault'}</span
			>
			<span class="vault-sub">
				{#if app.activeVault}{app.activeVault.cloud
						? serviceLabel(app.activeVault.cloud)
						: app.activeVault.kind === 'folder'
							? 'Folder'
							: app.activeVault.url
								? PROVIDERS[app.activeVault.provider].host
									? PROVIDERS[app.activeVault.provider].name
									: 'Git'
								: 'On this device'} · {app.vault.files.size} files{:else}{app.vault.files.size} files
					· in this tab only{/if}
			</span>
		</span>
		<span class="vault-go"
			><Icon name="chevronRight" size={15} /><span class="sr-only">Switch vault</span></span
		>
	</a>

	<button type="button" class="search" onclick={() => (app.paletteOpen = true)}>
		<Icon name="search" size={16} />
		<span>Jump to…</span>
		<kbd>{modKey}K</kbd>
	</button>

	<nav aria-label="Main">
		<ul class="nav">
			{#each nav as item (item.label)}
				<li class:in-bar={item.inBar} class:apart={item.apart}>
					<a href={item.href} aria-current={item.match(route) ? 'page' : undefined}>
						<Icon name={item.icon} size={17} />{item.label}
						{#if item.count}<span class="count">{item.count}</span>{/if}
					</a>
				</li>
			{/each}
		</ul>
	</nav>

	<div class="notes">
		<Favorites />
		<div class="notes-head">
			<h2>Notes <span>{notes.length}</span></h2>
			<button
				type="button"
				class="new"
				aria-label="New note"
				title="New note"
				onclick={() => (app.newNote = { title: '' })}><Icon name="plus" size={15} /></button
			>
		</div>
		<ul class="list">
			{#each notes as node (node.id)}
				<li>
					<a href={href.node(node.id)} aria-current={current === node.id ? 'page' : undefined}
						>{node.title}</a
					>
				</li>
			{/each}
		</ul>
	</div>

	<footer class="foot">
		<GitControl />
		<div class="foot-row">
			<a
				class="settings"
				href={href.settings()}
				aria-current={route.name === 'settings' ? 'page' : undefined}
				><Icon name="settings" size={15} />Settings</a
			>
			<button
				type="button"
				class="aa"
				bind:this={sizeButton}
				popovertarget="text-size-pop"
				aria-label="Aa: text size"
				title="Text size">Aa</button
			>
			<div id="text-size-pop" class="text-pop" popover use:lightDismiss={{ opener: sizeButton }}>
				<p class="pop-title" id="tsp-label">Text size</p>
				<div class="sizes" role="radiogroup" aria-labelledby="tsp-label">
					{#each TEXT_SIZES as s (s.value)}
						<button
							type="button"
							role="radio"
							aria-checked={app.textSize === s.value}
							onclick={() => app.setTextSize(s.value)}
							><span style:font-size={`${0.7 + (s.value - 90) / 100}rem`}>A</span>
							<span class="sr-only">{s.label}</span></button
						>
					{/each}
				</div>
			</div>
			<div class="theme" role="radiogroup" aria-label="Theme">
				{#each themes as t (t.value)}
					<button
						type="button"
						role="radio"
						aria-checked={app.theme === t.value}
						aria-label={t.label}
						title={t.label}
						onclick={() => app.setTheme(t.value)}
					>
						<Icon name={t.icon} size={15} />
					</button>
				{/each}
			</div>
		</div>
	</footer>
</div>

<style>
	.aa {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 1.9rem;
		margin-left: auto;
		border: 0;
		border-radius: 7px;
		background: none;
		color: var(--text-muted);
		font-family: var(--font-read);
		font-size: 0.95rem;
		font-weight: 600;
	}
	.aa:hover {
		background: var(--surface-2);
		color: var(--text);
	}
	.text-pop {
		position: fixed;
		inset: auto auto 4.5rem 1rem;
		margin: 0;
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow-lg);
	}
	.pop-title {
		margin: 0 0 0.5rem;
		color: var(--text-muted);
		font-size: 0.72rem;
		font-weight: 650;
		letter-spacing: 0.06em;
		text-transform: uppercase;
	}
	.sizes {
		flex-wrap: wrap;
		display: flex;
		align-items: flex-end;
		gap: 0.25rem;
	}
	.sizes button {
		display: grid;
		place-items: end center;
		width: 2.4rem;
		height: 2.6rem;
		padding-bottom: 0.3rem;
		border: 1px solid var(--border);
		border-radius: 8px;
		background: var(--surface);
		color: var(--text);
		font-family: var(--font-read);
		line-height: 1;
	}
	.sizes button[aria-checked='true'] {
		border-color: var(--accent);
		background: var(--accent);
		color: var(--on-accent);
	}
	.notes-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding-right: 0.5rem;
	}
	.notes-head h2 {
		flex: 1;
		margin-bottom: 0;
	}
	.notes-head {
		margin-bottom: 0.3rem;
	}
	.new {
		display: grid;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
	}
	.new:hover {
		background: var(--surface-2);
		color: var(--accent);
	}
	.count {
		margin-left: auto;
		padding: 0 0.45rem;
		border-radius: 999px;
		background: var(--todo-soft);
		color: var(--todo);
		font-size: 0.7rem;
		font-weight: 700;
		line-height: 1.3rem;
	}
	.sidebar {
		display: flex;
		flex-direction: column;
		height: 100%;
		padding: 1rem 0.75rem 0.75rem;
		gap: 0.5rem;
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.25rem 0.5rem 0.5rem;
	}
	.name {
		font-family: var(--font-read);
		font-size: 1.3rem;
		font-weight: 600;
		letter-spacing: -0.015em;
	}
	.close {
		display: none;
		margin-left: auto;
		padding: 0.35rem;
		border: 0;
		border-radius: 8px;
		background: none;
		color: var(--text-muted);
	}
	.vault {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		padding: 0.55rem 0.6rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface);
		text-align: left;
	}
	.vault-icon {
		display: grid;
		place-items: center;
		width: 1.9rem;
		height: 1.9rem;
		border-radius: 8px;
		background: var(--accent-soft);
		color: var(--accent);
	}
	.vault-text {
		display: flex;
		flex-direction: column;
		line-height: 1.25;
	}
	.vault-name {
		font-size: 0.85rem;
		font-weight: 600;
	}
	.vault-sub {
		color: var(--text-faint);
		font-size: 0.72rem;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 0.55rem;
		height: 2.3rem;
		padding: 0 0.5rem 0 0.7rem;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--bg);
		color: var(--text-faint);
		font-size: 0.85rem;
	}
	.search:hover {
		border-color: var(--border-strong);
		color: var(--text-muted);
	}
	.search kbd {
		margin-left: auto;
	}
	.nav,
	.notes .list {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.nav {
		margin-top: 0.4rem;
	}
	.nav .apart {
		margin-top: 0.6rem;
	}
	.nav a,
	.list a {
		display: flex;
		align-items: center;
		gap: 0.65rem;
		padding: 0.42rem 0.6rem;
		border-radius: 8px;
		color: var(--text-2);
		font-size: 0.875rem;
		font-weight: 500;
		text-decoration: none;
	}
	.nav a:hover,
	.list a:hover {
		background: var(--surface-2);
		color: var(--text);
	}
	.nav a[aria-current='page'],
	.list a[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent-strong);
		font-weight: 600;
	}
	.notes {
		flex: 1;
		min-height: 0;
		margin-top: 0.75rem;
		overflow-y: auto;
	}
	.notes-head h2 {
		display: flex;
		justify-content: space-between;
		margin: 0 0 0.3rem;
		padding: 0 0.6rem;
		color: var(--text-faint);
		font-size: 0.7rem;
		font-weight: 650;
		letter-spacing: 0.07em;
		text-transform: uppercase;
	}
	.list a {
		display: block;
		overflow: hidden;
		padding-block: 0.32rem;
		font-size: 0.84rem;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.foot {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.75rem 0.4rem 0;
		border-top: 1px solid var(--border);
	}
	.foot-row {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.settings {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		padding: 0.3rem 0.4rem;
		margin-left: -0.4rem;
		border-radius: 7px;
		color: var(--text-muted);
		font-size: 0.8rem;
		font-weight: 550;
		text-decoration: none;
	}
	.settings:hover,
	.settings[aria-current='page'] {
		background: var(--surface-2);
		color: var(--text);
	}
	.vault-go {
		display: grid;
		margin-left: auto;
		color: var(--text-faint);
	}
	.vault {
		color: inherit;
		text-decoration: none;
	}
	.vault:hover {
		border-color: var(--border-strong);
	}
	.theme {
		display: flex;
		padding: 2px;
		border-radius: 9px;
		background: var(--surface-2);
	}
	.theme button {
		display: grid;
		place-items: center;
		width: 1.75rem;
		height: 1.6rem;
		border: 0;
		border-radius: 7px;
		background: none;
		color: var(--text-faint);
	}
	.theme button[aria-checked='true'] {
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow-sm);
	}
	@media (max-width: 960px) {
		.close {
			display: grid;
		}
		/* The bottom bar has these: the room goes to the notes. */
		.search,
		.in-bar {
			display: none;
		}
		/* Large text on a short phone: all of it scrolls. */
		.sidebar {
			overflow-y: auto;
			overscroll-behavior: contain;
		}
		.notes {
			min-height: 6rem;
		}
		.nav a {
			min-height: 2.75rem;
			font-size: 0.95rem;
		}
		.vault {
			min-height: 3.25rem;
		}
		.list a {
			padding-block: 0.55rem;
			font-size: 0.92rem;
		}
		.new {
			width: 2.75rem;
			height: 2.75rem;
			margin-right: -0.5rem;
		}
		.text-pop {
			inset: auto auto calc(var(--nav-h, 0px) + 4rem) 1rem;
			max-width: calc(100vw - 2rem);
		}
		/* Phones and tablets: finger-sized targets (the bottom bar, below, clears the home indicator). */
		.foot {
			padding: 0.75rem 0 0.5rem;
		}
		.foot-row {
			flex-wrap: wrap;
			gap: 0.2rem;
		}
		.settings {
			flex: 1 0 auto;
			min-height: 2.75rem;
			padding: 0 0.25rem;
			margin-left: 0;
			font-size: 0.92rem;
		}
		.aa {
			width: 2.75rem;
			height: 2.75rem;
			font-size: 1.05rem;
		}
		.theme button {
			width: 2.4rem;
			height: 2.75rem;
		}
	}
	@media (pointer: coarse) {
		.sizes button {
			min-width: 2.75rem;
			min-height: 2.75rem;
		}
	}
</style>
