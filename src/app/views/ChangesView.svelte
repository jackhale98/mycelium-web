<script lang="ts">
	import type { CommitSummary } from '$lib/git/repo';
	import { diffLines, hunkBlocks, type DiffHunk } from '$lib/git/diff';
	import { settle } from '../actions/settle';
	import Icon from '../components/Icon.svelte';
	import { beginCloudSignIn } from '$lib/auth/oauth';
	import { serviceLabel } from '$lib/sync/services';
	import { OAUTH_CONFIG, OAUTH_REDIRECT } from '../config';
	import { app } from '../state.svelte';
	import { onMount, tick } from 'svelte';

	const STATUS = { added: 'A', modified: 'M', deleted: 'D' } as const;

	let message = $state('');
	let excluded = $state<Set<string>>(new Set());
	/** Diffs the person opened or closed; others follow the default (open for ≤3 files). */
	let toggled = $state<Map<string, boolean>>(new Map());
	interface FileDiff {
		hunks: DiffHunk[];
		headings: (string | null)[];
		added: number;
		removed: number;
		/** Attachments and images: no line diff, just the size. */
		binary?: number;
	}
	let diffs = $state<Map<string, FileDiff>>(new Map());
	let history = $state<CommitSummary[]>([]);
	let branches = $state<{ current: string; local: string[]; remote: string[] }>({
		current: '',
		local: [],
		remote: [],
	});
	let newBranch = $state('');
	let branching = $state(false);
	let branchField: HTMLInputElement | undefined = $state();
	let committing = $state(false);

	const changes = $derived(app.git.changes);
	const selected = $derived(changes.filter((c) => !excluded.has(c.path)).map((c) => c.path));
	const busy = $derived(app.sync.kind === 'busy');

	$effect(() => {
		document.title = `${app.cloud ? 'Sync' : 'Changes'} · Mycelium`;
	});

	// What was typed just before coming here belongs in the list.
	onMount(() => {
		if (app.workspace) void app.flush().then(() => app.refreshGit());
	});

	// Reload history and branches whenever HEAD may have moved.
	$effect(() => {
		void app.git.branch;
		void app.git.ahead;
		void app.git.behind;
		const ws = app.workspace;
		if (!ws) return;
		void ws.repo.log(30).then((h) => (history = h));
		void ws.branches().then((b) => (branches = b));
	});

	const isOpen = (path: string) => toggled.get(path) ?? changes.length <= 3;
	const allOpen = $derived(changes.length > 0 && changes.every((c) => isOpen(c.path)));

	/** The nearest org heading at or above a 1-based line, for hunk context. */
	function headingAbove(lines: string[], line: number): string | null {
		for (let i = Math.min(line, lines.length) - 1; i >= 0; i--) {
			const m = /^(\*+)[ \t]+(.*)$/.exec(lines[i]!);
			if (m) return `${m[1]} ${m[2]!.replace(/[ \t]+:[\w@#%:]+:[ \t]*$/, '').trim()}`;
		}
		return null;
	}

	// Load (and refresh, as files change) the diff and +/- counts of every changed file.
	$effect(() => {
		void app.rev;
		const ws = app.workspace;
		const paths = changes.map((c) => c.path);
		if (!ws) return;
		let cancelled = false;
		void Promise.all(
			paths.map(async (path) => {
				const { before, after, binary, size } = await ws.diff(path);
				if (binary)
					return [path, { hunks: [], headings: [], added: 0, removed: 0, binary: size ?? 0 }] as [
						string,
						FileDiff,
					];
				const hunks = diffLines(before ?? '', after ?? '');
				const lines = (after ?? before ?? '').split('\n');
				const headings = hunks.map((h) =>
					headingAbove(lines, after === null ? h.oldStart : h.newStart),
				);
				let added = 0;
				let removed = 0;
				for (const h of hunks)
					for (const l of h.lines) {
						if (l.kind === 'add') added++;
						else if (l.kind === 'remove') removed++;
					}
				return [path, { hunks, headings, added, removed }] as [string, FileDiff];
			}),
		).then((entries) => {
			if (!cancelled) diffs = new Map(entries);
		});
		return () => (cancelled = true);
	});

	function toggle(path: string) {
		const next = new Set(excluded);
		if (next.has(path)) next.delete(path);
		else next.add(path);
		excluded = next;
	}

	function show(path: string) {
		toggled = new Map(toggled).set(path, !isOpen(path));
	}

	function setAll(value: boolean) {
		toggled = new Map(changes.map((c) => [c.path, value]));
	}

	async function commit(e?: Event, thenSync = false) {
		e?.preventDefault();
		if (!message.trim() || selected.length === 0 || committing) return;
		committing = true;
		try {
			if (await app.commit(selected, message)) {
				message = '';
				excluded = new Set();
				toggled = new Map();
				if (thenSync) await app.syncRemote();
			}
		} finally {
			committing = false;
		}
	}

	function onkeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') void commit(e);
	}

	const dbx = $derived(app.cloudSync);
	const serviceName = $derived(app.cloud?.service.name ?? '');
	const toUpload = $derived.by(() => {
		void app.cloudSync;
		return [...(app.cloud?.pending ?? [])].sort();
	});
	let newPassword = $state('');

	/** Sign in again (Dropbox, OneDrive) or enter a new app password (WebDAV). */
	async function reconnect(e?: Event) {
		e?.preventDefault();
		const ws = app.cloud;
		if (!ws) return;
		const cloud = ws.record.cloud;
		if (cloud.service === 'webdav') {
			if (!newPassword) return;
			await app.reconnectCloud(ws.record.id, { password: newPassword });
			newPassword = '';
			return;
		}
		await beginCloudSignIn(cloud.service, OAUTH_CONFIG, OAUTH_REDIRECT(), 'app#/vaults', {
			renew: ws.record.id,
			sharepoint: !!cloud.sharepoint,
		});
	}

	async function discard(path: string) {
		if (!confirm(`Discard your uncommitted changes to ${path}? This can't be undone.`)) return;
		await app.discard(path);
	}

	async function create(e: Event) {
		e.preventDefault();
		const name = newBranch.trim();
		if (!name) return;
		await app.createBranch(name);
		newBranch = '';
		branching = false;
	}

	/** What a changed file is called: its note's title, or just its name. */
	const called = (path: string) => {
		void app.rev;
		return app.vault.file(path)?.index.title || path.split('/').pop()!;
	};

	const commits = (n: number) => `${n} ${n === 1 ? 'commit' : 'commits'}`;
	/** Where this branch stands with the remote, in words. */
	const standing = $derived(
		[
			app.git.behind ? `${commits(app.git.behind)} to pull` : '',
			app.git.ahead ? `${commits(app.git.ahead)} to push` : '',
		]
			.filter(Boolean)
			.join(', ') || 'In step with origin when last checked',
	);

	function when(ts: number) {
		const d = new Date(ts * 1000);
		const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
		if (days < 1) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
		if (days < 7)
			return d.toLocaleDateString(undefined, {
				weekday: 'short',
				hour: 'numeric',
				minute: '2-digit',
			});
		return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
	}
</script>

<div class="page wide">
	<h1>{app.cloud ? 'Sync' : 'Changes'}</h1>
	{#if app.workspace}
		<p class="lede">
			Edits are saved as you type. Commit them when you like, then sync to share them.
		</p>
	{/if}

	{#if app.cloud}
		<section class="panel stack" aria-labelledby="dbx-h">
			<div class="row dbx-head">
				<h2 id="dbx-h"><Icon name="cloud" size={16} />{serviceName}</h2>
				<button
					type="button"
					class="btn small primary"
					disabled={dbx.state === 'syncing'}
					onclick={() => app.syncCloud()}
					><Icon name="sync" size={14} />{dbx.state === 'syncing' ? 'Syncing…' : 'Sync now'}</button
				>
			</div>
			<p class="muted">
				This vault is the folder <strong>{app.cloud.record.cloud.root || '/'}</strong> in {serviceLabel(
					app.cloud.record.cloud,
				)}. Edits are kept in this browser and upload a few seconds after you stop typing; changes
				from your other devices come in when you open the app and every minute while it's open.
				{#if dbx.lastSync}Last synced {new Date(dbx.lastSync).toLocaleString(undefined, {
						dateStyle: 'medium',
						timeStyle: 'short',
					})}.{/if}
			</p>
			{#if dbx.state === 'offline'}
				<p class="notice info">
					<Icon name="info" size={16} /><span
						>You're offline. Keep editing; everything uploads when you reconnect.</span
					>
				</p>
			{:else if dbx.state === 'error'}
				<p class="notice warn" role="alert">
					<Icon name="alert" size={16} /><span>{dbx.message ?? 'The last sync failed.'}</span>
					{#if dbx.message?.includes('signed you out') && app.cloud.record.cloud.service !== 'webdav'}<button
							type="button"
							class="btn small"
							onclick={() => reconnect()}>Reconnect {serviceName}</button
						>{/if}
				</p>
				{#if dbx.message?.includes('signed you out') && app.cloud.record.cloud.service === 'webdav'}
					<form class="row" onsubmit={reconnect}>
						<input
							class="input"
							type="password"
							aria-label="New app password"
							placeholder="New app password"
							autocomplete="current-password"
							bind:value={newPassword}
						/>
						<button class="btn small" disabled={!newPassword}>Save and sync</button>
					</form>
				{/if}
			{/if}
			{#if dbx.conflicts}
				<p class="notice warn">
					<Icon name="alert" size={16} /><span
						>{dbx.conflicts === 1 ? 'A file was' : `${dbx.conflicts} files were`} changed here and elsewhere
						in the same place.</span
					>
					<button type="button" class="btn small" onclick={() => app.reviewConflicts()}
						>Resolve…</button
					>
				</p>
			{/if}
			{#if toUpload.length}
				<h3 class="sub">Waiting to upload</h3>
				<ul class="pending">
					{#each toUpload as path (path)}
						<li><Icon name="file" size={14} />{path}</li>
					{/each}
				</ul>
			{:else if dbx.state !== 'error'}
				<p class="muted"><Icon name="check" size={14} /> Everything is in {serviceName}.</p>
			{/if}
		</section>
	{:else if app.folder}
		<div class="notice info">
			<Icon name="folder" size={16} />
			<span
				>This vault is the folder <strong>{app.folder.record.name}</strong> on your computer. Edits are
				saved straight to its files — review and commit them with git (or anything else) as you normally
				would.</span
			>
		</div>
	{:else if !app.workspace}
		<div class="notice">
			<Icon name="info" size={16} />
			<span
				>This browser can't store a git repository (private window?), so the demo runs in memory
				only.</span
			>
		</div>
	{:else}
		<section class="panel bar" aria-label="Branch and remote">
			<div class="row">
				<label class="branch-pick">
					<Icon name="branch" size={15} />
					<span class="sr-only">Branch</span>
					<select
						value={branches.current}
						disabled={busy}
						onchange={(e) =>
							settle(
								e.currentTarget,
								app.switchBranch(e.currentTarget.value),
								() => branches.current ?? '',
							)}
					>
						{#each branches.local as b (b)}<option value={b}>{b}</option>{/each}
						{#if branches.remote.length}
							<optgroup label="Remote">
								{#each branches.remote as b (b)}<option value={b}>origin/{b}</option>{/each}
							</optgroup>
						{/if}
					</select>
				</label>
				<button
					type="button"
					class="btn small"
					aria-expanded={branching}
					aria-controls="new-branch"
					onclick={() => {
						branching = !branching;
						if (branching) void tick().then(() => branchField?.focus());
					}}><Icon name="plus" size={14} />New branch</button
				>
				{#if app.git.hasRemote}
					<div class="remote">
						<span class="standing" role="status">{standing}</span>
						<div class="ways">
							<button
								type="button"
								class="btn small quiet"
								title="Look for new commits, without changing anything"
								disabled={busy}
								onclick={() => app.fetchRemote()}>Fetch</button
							>
							<button
								type="button"
								class="btn small quiet"
								disabled={busy}
								onclick={() => app.pullOnly()}>Pull</button
							>
							<button
								type="button"
								class="btn small quiet"
								disabled={busy}
								onclick={() => app.push()}>Push</button
							>
							<button
								type="button"
								class="btn small sync"
								class:primary={app.git.ahead + app.git.behind > 0}
								title="Pull, then push your commits"
								disabled={busy}
								onclick={() => app.syncRemote()}><Icon name="sync" size={14} />Sync</button
							>
						</div>
					</div>
				{:else}
					<span class="standing">No remote: commits stay in this browser</span>
				{/if}
			</div>
			{#if branching}
				<form class="new-branch" id="new-branch" onsubmit={create}>
					<input
						class="input"
						placeholder="Name, such as ideas"
						aria-label="New branch name"
						autocapitalize="off"
						autocorrect="off"
						spellcheck="false"
						bind:this={branchField}
						bind:value={newBranch}
						pattern="[^\s~^:?*\[\\]+"
					/>
					<button class="btn small primary" disabled={!newBranch.trim() || busy}>Create</button>
				</form>
			{/if}
		</section>

		{#if app.unsettled.length}
			<div class="notice warn unsettled" role="status">
				<Icon name="alert" size={16} />
				<span
					>{app.unsettled.length === 1
						? `${called(app.unsettled[0]!.path)} was`
						: `${app.unsettled.length} files were`} changed here and on origin in ways that need you to
					choose. Nothing is merged until then.</span
				>
				<button type="button" class="btn small" onclick={() => app.reviewConflicts()}
					>Resolve…</button
				>
			</div>
		{/if}

		<section class="panel" aria-labelledby="wt-h">
			<div class="wt-head">
				<h2 id="wt-h">
					Uncommitted changes{#if changes.length}
						<span class="muted">{changes.length}</span>{/if}
				</h2>
				{#if changes.length > 1}
					<button type="button" class="btn small" onclick={() => setAll(!allOpen)}
						>{allOpen ? 'Collapse all' : 'Expand all'}</button
					>
				{/if}
			</div>
			{#if changes.length === 0}
				<p class="empty">Nothing to commit. Edit a note and it shows up here.</p>
			{:else}
				<form class="commit" onsubmit={commit}>
					<label class="sr-only" for="commit-msg">Commit message</label>
					<textarea
						id="commit-msg"
						class="input"
						rows="2"
						placeholder="What changed? (commit message)"
						bind:value={message}
						{onkeydown}></textarea>
					<div class="row">
						<span class="hint"
							>{selected.length === changes.length
								? changes.length === 1
									? '1 file'
									: `All ${changes.length} files`
								: `${selected.length} of ${changes.length} files`}<span class="keys"
								>&nbsp;· Ctrl/⌘ + Enter</span
							></span
						>
						{#if app.git.hasRemote}
							<button
								type="button"
								class="btn small"
								disabled={!message.trim() || selected.length === 0 || committing || busy}
								onclick={(e) => commit(e, true)}
								><Icon name="sync" size={14} />Commit and sync</button
							>
						{/if}
						<button
							class="btn small primary"
							disabled={!message.trim() || selected.length === 0 || committing}
							><Icon name="commit" size={15} />Commit</button
						>
					</div>
				</form>
				<ul class="files">
					{#each changes as c (c.path)}
						{@const d = diffs.get(c.path)}
						{@const opened = isOpen(c.path)}
						<li class:open={opened}>
							<div class="file-row">
								<input
									type="checkbox"
									checked={!excluded.has(c.path)}
									onchange={() => toggle(c.path)}
									aria-label={`Include ${c.path} in commit`}
								/>
								<button
									type="button"
									class="toggle"
									onclick={() => show(c.path)}
									aria-expanded={opened}
									aria-controls={`diff-${c.path}`}
								>
									<span class={`st ${c.status}`} title={c.status}>{STATUS[c.status]}</span>
									<span class="what"
										><span class="called">{called(c.path)}</span><span class="path">{c.path}</span
										></span
									>
									{#if d}<span class="counts"
											><span class="plus">+{d.added}</span><span class="minus">−{d.removed}</span
											></span
										>{/if}
									<span class="chev" class:up={opened}><Icon name="chevronDown" size={16} /></span>
								</button>
								<button
									type="button"
									class="icon-btn"
									aria-label={`Discard changes to ${c.path}`}
									title="Discard changes"
									onclick={() => discard(c.path)}><Icon name="undo" size={15} /></button
								>
							</div>
							{#if opened}
								<div
									class="diff"
									id={`diff-${c.path}`}
									role="region"
									aria-label={`Diff of ${c.path}`}
								>
									{#if !d}
										<p class="empty">Loading…</p>
									{:else if d.binary !== undefined}
										<p class="empty">
											Binary file{c.status === 'deleted'
												? ' removed'
												: ` · ${d.binary < 1024 ? `${d.binary} B` : `${Math.round(d.binary / 1024)} KB`}`}
										</p>
									{:else if d.hunks.length === 0}
										<p class="empty">No textual changes.</p>
									{:else}
										{#each d.hunks as hunk, i (i)}
											<div class="hunk-head">
												<span>Line {hunk.newStart}</span>
												{#if d.headings[i]}<span class="in">{d.headings[i]}</span>{/if}
												{#if c.status === 'modified'}
													<button
														type="button"
														class="btn small revert"
														title="Put just this block back as it was committed"
														aria-label={`Revert this change${d.headings[i] ? ` (${d.headings[i]})` : ''} in ${c.path}`}
														onclick={() => app.revertHunk(c.path, i)}
														><Icon name="undo" size={13} />{hunkBlocks(hunk).some((b) => b && b > 0)
															? 'Revert all'
															: 'Revert'}</button
													>
												{/if}
											</div>
											{@const blocks = hunkBlocks(hunk)}
											{@const several = c.status === 'modified' && blocks.some((b) => b && b > 0)}
											{#each hunk.lines as line, j (j)}
												{#if several && blocks[j] !== null && blocks[j] !== blocks[j - 1]}
													<!-- Several changes in this block: each can go back on its own. -->
													<div class="change-head">
														<button
															type="button"
															class="btn small revert"
															title="Put just this change back as it was committed"
															aria-label={`Revert the change at line ${line.newNo ?? line.oldNo} in ${c.path}`}
															onclick={() => app.revertHunk(c.path, i, blocks[j]!)}
															><Icon name="undo" size={12} />Revert this</button
														>
													</div>
												{/if}
												<div class={`ln ${line.kind}`}>
													<span class="no old">{line.oldNo ?? ''}</span><span class="no"
														>{line.newNo ?? line.oldNo ?? ''}</span
													><span class="sign"
														>{line.kind === 'add' ? '+' : line.kind === 'remove' ? '−' : ' '}</span
													><code>{line.text || ' '}</code>
												</div>
											{/each}
										{/each}
									{/if}
								</div>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
			<label class="auto">
				<input
					type="checkbox"
					checked={!!app.activeVault?.autoCommit}
					onchange={(e) =>
						settle(
							e.currentTarget,
							app.updateVault({ autoCommit: e.currentTarget.checked }),
							() => !!app.activeVault?.autoCommit,
						)}
				/>
				Commit every edit by itself, with a message written for you
			</label>
		</section>

		<section class="panel" aria-labelledby="hist-h">
			<h2 id="hist-h"><Icon name="history" size={16} /> History</h2>
			{#if history.length === 0}
				<p class="empty">No commits yet.</p>
			{:else}
				<ol class="history">
					{#each history as c, i (c.oid)}
						<li>
							<span class="msg">{c.message.split('\n')[0]}</span>
							{#if app.git.hasRemote && i < app.git.ahead}<span class="tag">to push</span>{/if}
							<span class="meta"
								>{c.author.name} · {when(c.author.timestamp)} ·
								<span class="oid">{c.oid.slice(0, 7)}</span></span
							>
						</li>
					{/each}
				</ol>
			{/if}
		</section>
	{/if}
</div>

<style>
	.dbx-head {
		justify-content: space-between;
		align-items: center;
	}
	.dbx-head h2 {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		margin: 0;
	}
	.sub {
		margin: 0;
		font-size: 0.85rem;
	}
	.pending {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		margin: 0;
		padding: 0;
		font-family: var(--font-mono);
		font-size: 0.8rem;
		list-style: none;
		overflow-wrap: anywhere;
	}
	.pending li {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	/* The full width, like the agenda: long lines in diffs need it. */
	.wide {
		max-width: none;
		padding-inline: 2.5rem;
	}
	.unsettled {
		align-items: center;
		margin-block: 1.25rem;
	}
	.unsettled span {
		flex: 1;
	}
	.bar .row {
		gap: 0.75rem;
	}
	.branch-pick {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		color: var(--text-2);
	}
	select {
		height: 2rem;
		padding: 0 0.5rem;
		border: 1px solid var(--border-strong);
		border-radius: 8px;
		background: var(--surface);
		color: var(--text);
		font-family: var(--font-mono);
		font-size: 0.82rem;
	}
	.new-branch {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.9rem;
	}
	.new-branch .input {
		flex: 0 1 16rem;
		min-width: 0;
		height: 2rem;
		font-family: var(--font-mono);
		font-size: 0.8rem;
	}
	.remote {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.9rem;
		margin-left: auto;
	}
	.standing {
		color: var(--text-muted);
		font-size: 0.82rem;
	}
	.ways {
		display: flex;
		align-items: center;
		gap: 0.15rem;
	}
	.sync {
		margin-left: 0.4rem;
	}
	/* Each step by itself, for those who want it: Sync does them all. */
	.quiet {
		border-color: transparent;
		background: none;
		color: var(--text-2);
	}
	h2 {
		display: flex;
		align-items: center;
		gap: 0.45rem;
	}
	.muted {
		color: var(--text-muted);
		font-size: 0.82rem;
		font-weight: 500;
	}
	.empty {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.88rem;
	}
	.files {
		margin: 0 0 1rem;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		list-style: none;
		overflow: hidden;
	}
	.files li + li {
		border-top: 1px solid var(--border);
	}
	.wt-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin-bottom: 1rem;
	}
	.wt-head h2 {
		margin: 0;
	}
	.file-row {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		padding: 0 0.35rem 0 0.7rem;
	}
	.toggle {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: center;
		gap: 0.6rem;
		min-height: 2.75rem;
		padding: 0.4rem 0.3rem;
		border: 0;
		background: none;
		color: var(--text);
		text-align: left;
		cursor: pointer;
	}
	.toggle:hover .called {
		color: var(--accent);
	}
	.counts {
		display: flex;
		gap: 0.4rem;
		margin-left: auto;
		font-family: var(--font-mono);
		font-size: 0.74rem;
		font-weight: 600;
	}
	.plus {
		color: var(--accent);
	}
	.minus {
		color: var(--danger);
	}
	.chev {
		display: grid;
		color: var(--text-muted);
		transition: transform 0.15s var(--ease);
	}
	.chev.up {
		transform: rotate(180deg);
	}
	.st {
		flex: none;
		display: grid;
		place-items: center;
		width: 1.3rem;
		height: 1.3rem;
		border-radius: 5px;
		font-family: var(--font-mono);
		font-size: 0.72rem;
		font-weight: 700;
	}
	.st.modified {
		background: var(--todo-soft);
		color: var(--todo);
	}
	.st.added {
		background: var(--accent-soft);
		color: var(--accent-strong);
	}
	.st.deleted {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.what {
		display: flex;
		flex-direction: column;
		min-width: 0;
	}
	.called,
	.path {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.called {
		color: var(--text);
		font-size: 0.9rem;
		font-weight: 600;
	}
	.path {
		color: var(--text-muted);
		font-family: var(--font-mono);
		font-size: 0.72rem;
	}
	.icon-btn {
		display: grid;
		place-items: center;
		width: 2.4rem;
		height: 2.4rem;
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--text-muted);
	}
	.icon-btn:hover {
		background: var(--danger-soft);
		color: var(--danger);
	}
	.diff {
		max-height: 60vh;
		overflow: auto;
		border-top: 1px solid var(--border);
		background: var(--bg);
		font-family: var(--font-mono);
		font-size: 0.76rem;
		line-height: 1.55;
	}
	.diff .empty {
		padding: 0.8rem;
	}
	/* One change among several in a block: its own small Revert, right-aligned. */
	.change-head {
		display: flex;
		justify-content: flex-end;
		padding: 0.1rem 0.5rem;
		border-top: 1px dashed var(--border);
	}
	.change-head .revert {
		height: 1.6rem;
		border-color: transparent;
		background: none;
		color: var(--text-2);
		font-family: var(--font-ui);
		padding: 0 0.55rem;
		font-size: 0.74rem;
	}
	.change-head .revert:hover {
		background: var(--surface-2);
	}
	.hunk-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.2rem 0.8rem;
		padding: 0.25rem 0.6rem;
		background: var(--surface-2);
		color: var(--text-muted);
	}
	.hunk-head .revert {
		height: 1.6rem;
		margin-left: auto;
		padding: 0 0.5rem;
		font-family: var(--font-ui);
		font-size: 0.75rem;
	}
	.hunk-head .in {
		color: var(--text-2);
		font-weight: 600;
	}
	.ln {
		display: grid;
		grid-template-columns: 2.6rem 2.6rem 1.2rem 1fr;
	}
	.no {
		padding-right: 0.5rem;
		color: var(--text-muted);
		text-align: right;
		user-select: none;
	}
	.sign {
		color: var(--text-muted);
		user-select: none;
	}
	.ln code {
		white-space: pre-wrap;
		word-break: break-word;
	}
	.ln.add {
		background: color-mix(in oklab, var(--accent) 13%, transparent);
	}
	.ln.remove {
		background: color-mix(in oklab, var(--danger) 13%, transparent);
	}
	.commit {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		margin-bottom: 1.1rem;
	}
	.commit .hint {
		margin-right: auto;
	}
	.commit textarea {
		height: auto;
		padding: 0.6rem 0.8rem;
		font-family: var(--font-ui);
		resize: vertical;
	}
	.hint {
		color: var(--text-muted);
		font-size: 0.78rem;
	}
	.auto {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin-top: 1rem;
		color: var(--text-muted);
		font-size: 0.8rem;
	}
	.history {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.history li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0.25rem 0.6rem;
		padding: 0.5rem 0;
	}
	.history li + li {
		border-top: 1px solid var(--border);
	}
	.oid {
		font-family: var(--font-mono);
	}
	.msg {
		flex: 1;
		min-width: 0;
		font-size: 0.9rem;
		overflow-wrap: anywhere;
	}
	.tag {
		padding: 0 0.4rem;
		border-radius: 999px;
		background: var(--todo-soft);
		color: var(--todo);
		font-size: 0.68rem;
		font-weight: 650;
	}
	.meta {
		color: var(--text-muted);
		font-size: 0.76rem;
	}
	@media (max-width: 720px) {
		.wide {
			padding-inline: 1rem;
		}
		/* Branch, then where it stands, then the ways to sync across the width. */
		.branch-pick {
			flex: 1;
			min-width: 0;
		}
		.branch-pick select {
			flex: 1;
			min-width: 0;
		}
		.remote {
			width: 100%;
			margin-left: 0;
		}
		.standing {
			width: 100%;
		}
		.ways {
			width: 100%;
		}
		.sync {
			flex: 1;
		}
		.commit .hint {
			width: 100%;
		}
		.commit .btn {
			flex: 1;
		}
		.keys {
			display: none;
		}
		.history .meta {
			width: 100%;
		}
		.ln {
			grid-template-columns: 2.2rem 1rem 1fr;
		}
		.no.old {
			display: none;
		}
		.files {
			margin-inline: -0.4rem;
		}
	}
	@media (pointer: coarse) {
		.bar .btn,
		.commit .btn,
		.bar select,
		.new-branch .input {
			height: 2.75rem;
		}
	}
</style>
