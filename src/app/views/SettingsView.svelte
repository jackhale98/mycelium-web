<script lang="ts">
	import { orgDurationUnitsLisp } from '$lib/org';
	import { settle } from '../actions/settle';
	import { SWIPE_LABELS } from '../swipe';
	const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');
	import RemindersSettings from '../components/RemindersSettings.svelte';
	import ResyncPanel from '../components/ResyncPanel.svelte';
	import StuckEditor from '../components/StuckEditor.svelte';
	import { serviceLabel } from '$lib/sync/services';
	import { PROVIDERS } from '$lib/git/providers';
	import Icon from '../components/Icon.svelte';
	import CaptureTemplatesEditor from '../components/CaptureTemplatesEditor.svelte';
	import KeywordEditor from '../components/KeywordEditor.svelte';
	import SettingsTransfer from '../components/SettingsTransfer.svelte';
	import { href, router } from '../router.svelte';
	import {
		app,
		DEFAULT_SWIPE_TRAY,
		SWIPE_CHOICES,
		TEXT_SIZES,
		type SwipeChoice,
		type ThemeChoice,
	} from '../state.svelte';

	let { tab = null }: { tab?: string | null } = $props();

	const TABS = [
		{ id: 'appearance', label: 'Appearance' },
		{ id: 'tasks', label: 'Tasks' },
		{ id: 'capture', label: 'Capture' },
		{ id: 'reminders', label: 'Reminders' },
		{ id: 'vault', label: 'Vault' },
		{ id: 'about', label: 'About' },
	] as const;
	const current = $derived(TABS.some((t) => t.id === tab) ? tab : 'appearance');

	const vault = $derived(app.activeVault);

	let token = $state('');
	let proxy = $state(app.activeVault?.corsProxy ?? '');
	let authorName = $state(app.activeVault?.author.name ?? '');
	let authorEmail = $state(app.activeVault?.author.email ?? '');
	let roamDir = $state(app.layout.roamDir);
	let dailyDir = $state(app.layout.dailyDir);
	let dailyFormat = $state(app.layout.dailyFormat);
	// It may be found to be another one meanwhile (a resync, a pull).
	const layoutNow = $derived(JSON.stringify(app.layout));
	$effect(() => {
		({ roamDir, dailyDir, dailyFormat } = JSON.parse(layoutNow) as typeof app.layout);
	});
	let imageDir = $state(app.imageDir);

	/** Said where every message is: Save can be far down the page. */
	function flash(message: string) {
		if (app.sync.kind !== 'busy') app.sync = { kind: 'done', message };
	}

	async function saveConnection(e: SubmitEvent) {
		e.preventDefault();
		if (!app.mayEdit()) return;
		await app.updateVault({
			corsProxy: proxy.trim() || null,
			author: { name: authorName.trim() || 'Mycelium', email: authorEmail.trim() },
			...(token.trim()
				? { credentials: { token: token.trim(), username: vault?.credentials?.username } }
				: {}),
		});
		token = '';
		flash('Connection saved');
	}

	async function saveLayout(e: SubmitEvent) {
		e.preventDefault();
		if (!app.mayEdit()) return;
		await app.updateVault({
			layout: {
				roamDir: roamDir.trim().replace(/^\/+|\/+$/g, ''),
				dailyDir: dailyDir.trim().replace(/^\/+|\/+$/g, '') || 'daily',
				dailyFormat,
			},
			imageDir: imageDir.trim().replace(/^\/+|\/+$/g, ''),
		});
		flash('Vault layout saved');
	}

	const themes: { value: ThemeChoice; label: string }[] = [
		{ value: 'system', label: 'System' },
		{ value: 'light', label: 'Light' },
		{ value: 'dark', label: 'Dark' },
	];

	$effect(() => {
		document.title = 'Settings · Mycelium';
	});

	/** The headings the inbox file has, to choose one. */
	const inboxHeads = $derived.by(() => {
		void app.rev;
		const file = app.inboxPath ? app.vault.file(app.inboxPath) : null;
		return [...new Set(file?.index.headlines.map((h) => h.title))];
	});
	/** The capture templates that file into the inbox, by name. */
	const intoInbox = $derived(
		app.captureTemplates.filter((t) => t.target.kind === 'inbox').map((t) => t.name),
	);
</script>

<div class="page settings">
	<h1>Settings</h1>
	<p class="lede">
		{vault ? `For ${vault.name}.` : 'You are using the demo vault.'}
		<a href={href.vaults()}>Manage vaults</a>
	</p>
	<nav class="tabs" aria-label="Settings sections">
		{#each TABS as t (t.id)}
			<a
				href={href.settings(t.id === 'appearance' ? undefined : t.id)}
				aria-current={current === t.id ? 'page' : undefined}>{t.label}</a
			>
		{/each}
	</nav>

	{#if current === 'appearance'}
		<section class="panel stack" aria-labelledby="appearance-h">
			<h2 id="appearance-h">Appearance</h2>
			<div class="field">
				<span class="label" id="th-label">Theme</span>
				<div class="segmented" role="radiogroup" aria-labelledby="th-label">
					{#each themes as t (t.value)}
						<button
							type="button"
							role="radio"
							aria-checked={app.theme === t.value}
							onclick={() => app.setTheme(t.value)}>{t.label}</button
						>
					{/each}
				</div>
			</div>
			<div class="field">
				<span class="label" id="ts-label">Text size</span>
				<div class="segmented" role="radiogroup" aria-labelledby="ts-label">
					{#each TEXT_SIZES as s (s.value)}
						<button
							type="button"
							role="radio"
							aria-checked={app.textSize === s.value}
							onclick={() => app.setTextSize(s.value)}>{s.label}</button
						>
					{/each}
				</div>
				<p class="preview">
					The quick brown fox links two notes. <span class="hint keys"
						>Ctrl/⌘ + Alt + = / − / 0 also change it.</span
					>
				</p>
			</div>
			<div class="field">
				<span class="label" id="lb-label">Line breaks in paragraphs</span>
				<div class="segmented" role="radiogroup" aria-labelledby="lb-label">
					<button
						type="button"
						role="radio"
						aria-checked={!app.joinLines}
						onclick={() => app.setJoinLines(false)}>Keep as written</button
					>
					<button
						type="button"
						role="radio"
						aria-checked={app.joinLines}
						onclick={() => app.setJoinLines(true)}>Join into paragraphs</button
					>
				</div>
				<p class="hint">
					Keep shows each line where you broke it, as Emacs does. Join flows lines together, as
					org's HTML export does; pick it if you wrap lines with M-q.
				</p>
			</div>
			<div class="field">
				<span class="label" id="ed-label">Editor</span>
				<div class="segmented" role="radiogroup" aria-labelledby="ed-label">
					<button
						type="button"
						role="radio"
						aria-checked={app.livePreview}
						onclick={() => app.setLivePreview(true)}>Live preview</button
					>
					<button
						type="button"
						role="radio"
						aria-checked={!app.livePreview}
						onclick={() => app.setLivePreview(false)}>Source</button
					>
				</div>
				<p class="hint">
					Live preview hides markup (emphasis marks, leading stars, link brackets) except where the
					cursor is, draws bullets and checkboxes, and typesets maths. Source shows the org text as
					it is.
				</p>
			</div>
		</section>
		<section class="panel stack" aria-labelledby="links-h">
			<h2 id="links-h">Link suggestions</h2>
			<p class="hint">
				Other notes' titles and aliases written as plain text in a note are suggested as links:
				underlined in the text, and listed under the note's backlinks. Linking writes an ordinary
				<code>[[id:…][words]]</code> link, keeping your words.
			</p>
			<label class="check"
				><input
					type="checkbox"
					checked={app.mentionMarks}
					onchange={(e) => app.setMentionMarks(e.currentTarget.checked)}
				/>
				Underline suggestions in the text (reading and editing)</label
			>
			<label class="check"
				><input
					type="checkbox"
					checked={app.mentionEvery}
					onchange={(e) => app.setMentionEvery(e.currentTarget.checked)}
				/>
				Suggest every mention of a note, not just the first in each note</label
			>
			{#if app.mentionIgnore.length}
				<div class="field">
					<span class="label" id="ign-label">Never suggested</span>
					<ul class="ignored" aria-labelledby="ign-label">
						{#each app.mentionIgnore as id (id)}
							<li>
								<span>{app.vault.node(id)?.title ?? id}</span>
								<button
									type="button"
									class="btn small"
									onclick={() => void app.ignoreMention(id, false)}>Suggest again</button
								>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</section>
	{:else if current === 'tasks'}
		<section class="panel stack" aria-labelledby="workflow-h">
			<h2 id="workflow-h">Workflow: TODO keywords</h2>
			{#key app.activeId}<KeywordEditor />{/key}
		</section>
		<section class="panel stack" aria-labelledby="inbox-h">
			<h2 id="inbox-h">Inbox and weekly review</h2>
			<p class="hint">
				Things not yet decided: every open heading at the top of a file, or only what’s under one
				heading of it. <a href={href.triage()}>Process the inbox</a> goes through them one at a time,
				and the weekly review starts with them.
			</p>
			<div class="pair">
				<label class="field"
					><span>Inbox file</span>
					<input
						class="input"
						list="s-inbox-files"
						value={app.activeVault?.inbox || 'inbox.org'}
						placeholder="inbox.org"
						autocapitalize="off"
						spellcheck="false"
						onchange={(e) =>
							settle(
								e.currentTarget,
								app.setInbox(e.currentTarget.value, app.inboxHeading),
								() => app.activeVault?.inbox || 'inbox.org',
							)}
					/>
					<datalist id="s-inbox-files"
						>{#each [...app.vault.files.keys()].sort() as p (p)}<option value={p}
							></option>{/each}</datalist
					>
				</label>
				<label class="field"
					><span>Under heading</span>
					<input
						class="input"
						list="s-inbox-heads"
						value={app.inboxHeading ?? ''}
						placeholder="(the whole file)"
						autocapitalize="off"
						spellcheck="false"
						onchange={(e) =>
							settle(
								e.currentTarget,
								app.setInbox(app.activeVault?.inbox || 'inbox.org', e.currentTarget.value),
								() => app.inboxHeading ?? '',
							)}
					/>
					<datalist id="s-inbox-heads"
						>{#each inboxHeads as h (h)}<option value={h}></option>{/each}</datalist
					>
				</label>
			</div>
			<p class="hint" role="status">
				{#if !app.inboxPath}
					No such file yet: the first capture makes it.
				{:else if !app.inboxHeadingFound}
					No heading “{app.inboxHeading}” in {app.inboxPath} yet: the first capture adds it.
				{:else}
					{app.inbox.length} undecided {app.inboxHeading ? `under “${app.inboxHeading}” in` : 'in'}
					{app.inboxPath}.
				{/if}
				{#if intoInbox.length}
					Captured here: {intoInbox.join(', ')}.
				{:else}
					No capture template files into it: choose “The inbox” for one in
					<a href={href.settings('capture')}>Capture</a>.
				{/if}
			</p>
			<fieldset class="waiting">
				<legend>Waiting states (shown in the review's “Waiting on others”)</legend>
				{#each app.vault.keywords.todoKeywords as k (k)}
					<label class="check"
						><input
							type="checkbox"
							checked={app.waitKeywords.includes(k)}
							onchange={(e) =>
								settle(
									e.currentTarget,
									app.updateVault({
										waitKeywords: e.currentTarget.checked
											? [...app.waitKeywords, k]
											: app.waitKeywords.filter((w) => w !== k),
									}),
									() => app.waitKeywords.includes(k),
								)}
						/>
						{k}</label
					>
				{/each}
			</fieldset>
			<div class="hours">
				<label class="field"
					><span>Working day starts</span><input
						type="time"
						class="input"
						value={app.workHours.start}
						onchange={(e) =>
							e.currentTarget.value &&
							settle(
								e.currentTarget,
								app.updateVault({ workHours: { ...app.workHours, start: e.currentTarget.value } }),
								() => app.workHours.start,
							)}
					/></label
				>
				<label class="field"
					><span>and ends</span><input
						type="time"
						class="input"
						value={app.workHours.end}
						onchange={(e) =>
							e.currentTarget.value &&
							settle(
								e.currentTarget,
								app.updateVault({ workHours: { ...app.workHours, end: e.currentTarget.value } }),
								() => app.workHours.end,
							)}
					/></label
				>
			</div>
			<p class="hint">The planner counts free time between these.</p>
		</section>
		<section class="panel stack" aria-labelledby="effort-h">
			<h2 id="effort-h">Effort estimates</h2>
			<p class="hint">
				An <code>Effort</code> is a task's whole estimate (<code>0:30</code>, <code>3h</code>,
				<code>2d</code>). The planner plans it in sessions: timestamps in the task, one per stretch
				of work. How long a “day” of effort is follows org's
				<span class="var">org-duration-units</span>: 24 hours unless you count working days.
			</p>
			<div class="hours">
				<label class="field"
					><span>A day of effort is</span>
					<span class="unit"
						><input
							type="number"
							class="input"
							min="1"
							max="24"
							step="0.5"
							value={app.activeVault?.effortDayHours ?? 24}
							onchange={(e) => {
								const v = Number(e.currentTarget.value);
								if (v >= 1 && v <= 24) app.updateVault({ effortDayHours: v });
							}}
						/> hours</span
					></label
				>
				<label class="field"
					><span>A week of effort is</span>
					<span class="unit"
						><input
							type="number"
							class="input"
							min="1"
							max="7"
							step="1"
							value={app.activeVault?.effortWeekDays ?? 7}
							onchange={(e) => {
								const v = Number(e.currentTarget.value);
								if (v >= 1 && v <= 7) app.updateVault({ effortWeekDays: v });
							}}
						/> days</span
					></label
				>
			</div>
			<p class="hint">
				So <code>2d</code> is {(app.effortUnits['d']! * 2) / 60} hours of work. For Emacs to read durations
				the same way, add this to its configuration:
			</p>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (it scrolls sideways) -->
			<pre class="lisp" tabindex="0" role="region" aria-label="Emacs configuration"><code
					>{orgDurationUnitsLisp(app.effortUnits)}</code
				></pre>
			<button
				type="button"
				class="btn small"
				onclick={() => navigator.clipboard?.writeText(orgDurationUnitsLisp(app.effortUnits))}
				>Copy</button
			>
		</section>
		<section class="panel stack" aria-labelledby="swipe-h">
			<h2 id="swipe-h">Swipe actions</h2>
			<p class="hint">
				On touch screens, swipe a task to the right to mark it done (or reopen it), or to the left
				for buttons: the two you choose here, then More for everything else. Saved on this device.
			</p>
			<div class="swipe-picks">
				{#each [0, 1] as slot (slot)}
					<label class="field">
						<span>{slot === 0 ? 'First button' : 'Second button'}</span>
						<select
							class="input"
							value={app.swipeTray[slot]}
							onchange={(e) => {
								const picks = [...app.swipeTray];
								const choice = e.currentTarget.value as SwipeChoice;
								// Choosing what the other slot has swaps them.
								const other = picks.indexOf(choice);
								if (other !== -1 && other !== slot) picks[other] = picks[slot]!;
								picks[slot] = choice;
								app.setSwipeTray(picks);
							}}
						>
							{#each SWIPE_CHOICES as c (c)}<option value={c}>{SWIPE_LABELS[c]}</option>{/each}
						</select>
					</label>
				{/each}
			</div>
			<p class="swipe-preview" aria-label="Preview of the buttons a left swipe shows">
				{#each app.swipeTray as c (c)}<span>{SWIPE_LABELS[c]}</span>{/each}<span class="more"
					>More</span
				>
			</p>
			<button
				type="button"
				class="btn small"
				disabled={app.swipeTray.join() === DEFAULT_SWIPE_TRAY.join()}
				onclick={() => app.setSwipeTray([...DEFAULT_SWIPE_TRAY])}>Use the defaults</button
			>
		</section>
		<section class="panel stack" aria-labelledby="logging-h">
			<h2 id="logging-h">Task logging</h2>
			<p class="hint">
				Mirrors org's logging options. Detected from your files; Emacs' defaults otherwise.
			</p>
			<label class="check"
				><input
					type="checkbox"
					checked={app.logSettings.logDone}
					onchange={(e) =>
						settle(
							e.currentTarget,
							app.updateVault({ log: { ...(vault?.log ?? {}), logDone: e.currentTarget.checked } }),
							() => !!app.logSettings.logDone,
						)}
				/>
				Stamp <code>CLOSED:</code> when a task is done <span class="var">org-log-done</span></label
			>
			<label class="check"
				><input
					type="checkbox"
					checked={app.logSettings.logRepeat}
					onchange={(e) =>
						settle(
							e.currentTarget,
							app.updateVault({
								log: { ...(vault?.log ?? {}), logRepeat: e.currentTarget.checked },
							}),
							() => !!app.logSettings.logRepeat,
						)}
				/>
				Record <code>LAST_REPEAT</code> and a state note when a repeating task is done
				<span class="var">org-log-repeat</span></label
			>
			<label class="check"
				><input
					type="checkbox"
					checked={app.logSettings.logIntoDrawer !== null}
					onchange={(e) => {
						const v = e.currentTarget.checked ? 'LOGBOOK' : null;
						void settle(
							e.currentTarget,
							app.updateVault({ log: { ...(vault?.log ?? {}), logIntoDrawer: v } }),
							() => app.logSettings.logIntoDrawer !== null,
						);
					}}
				/>
				Put state notes in a <code>:LOGBOOK:</code> drawer
				<span class="var">org-log-into-drawer</span></label
			>
		</section>
		<section class="panel stack" aria-labelledby="stuck-h">
			<h2 id="stuck-h">Stuck projects</h2>
			<p class="hint">
				What the agenda’s Stuck view lists, as org’s <code>org-stuck-projects</code> defines it: projects
				with no next action under them.
			</p>
			<StuckEditor idPrefix="s-stuck" />
		</section>
	{:else if current === 'capture'}
		<section class="panel stack" aria-labelledby="capture-h">
			<h2 id="capture-h">Capture templates</h2>
			{#key app.activeId}<CaptureTemplatesEditor />{/key}
		</section>
	{:else if current === 'reminders'}
		<section class="panel stack" aria-labelledby="reminders-h">
			<h2 id="reminders-h">Reminders</h2>
			<RemindersSettings />
		</section>
	{:else if current === 'vault'}
		{#if vault?.cloud}
			<section class="panel stack" aria-labelledby="conn-h">
				<h2 id="conn-h">{serviceLabel(vault.cloud)}</h2>
				<dl class="facts">
					<dt>Folder</dt>
					<dd><code>{vault.cloud.root || '/'}</code></dd>
					{#if vault.cloud.url}<dt>Server</dt>
						<dd><code>{vault.cloud.url}</code></dd>{/if}
					{#if vault.cloud.account}<dt>Account</dt>
						<dd>{vault.cloud.account}</dd>{/if}
					<dt>Access</dt>
					<dd>
						{vault.cloud.service === 'webdav'
							? 'App password kept only in this browser'
							: 'Signed in; the sign-in is kept only in this browser'}{vault.cloud.service ===
							'webdav' && vault.cloud.proxy
							? ' · through the sync relay'
							: ''}
					</dd>
				</dl>
			</section>
		{/if}
		{#if vault}
			{#if vault.kind === 'folder'}
				<section class="panel stack" aria-labelledby="conn-h">
					<h2 id="conn-h">Folder on this computer</h2>
					<p class="hint">
						<strong>{vault.name}</strong>: edits are written straight to its files. Changes made
						there by other programs show up here.
					</p>
				</section>
			{:else if !vault.cloud}
				<form class="panel stack" onsubmit={saveConnection} aria-labelledby="conn-h">
					<h2 id="conn-h">Repository</h2>
					<dl class="facts">
						{#if vault.url}
							<dt>Remote</dt>
							<dd><code>{vault.url.replace(/^https:\/\//, '').replace(/\.git$/, '')}</code></dd>
							<dt>Access</dt>
							<dd>
								{vault.credentials?.oauth
									? `Signed in with ${PROVIDERS[vault.provider].name}`
									: vault.credentials
										? 'Token saved in this browser'
										: 'Read-only (no token)'}
							</dd>
						{:else}
							<dt>Remote</dt>
							<dd>None: commits stay in this browser</dd>
						{/if}
						<dt>Branch</dt>
						<dd>
							<Icon name="branch" size={14} />
							{app.git.branch} · <a href={href.changes()}>Changes and history</a>
						</dd>
					</dl>
					<div class="row two">
						<div class="field">
							<label for="s-an">Commit name</label><input
								id="s-an"
								class="input"
								bind:value={authorName}
							/>
						</div>
						<div class="field">
							<label for="s-ae">Commit email</label><input
								id="s-ae"
								class="input"
								type="email"
								bind:value={authorEmail}
							/>
						</div>
					</div>
					{#if vault.url}
						<details class="more">
							<summary>Access token and sync proxy</summary>
							<div class="field">
								<label for="s-token"
									>{vault.credentials ? 'Replace access token' : 'Add an access token'}</label
								>
								<input
									id="s-token"
									class="input"
									type="password"
									bind:value={token}
									placeholder={vault.credentials ? 'Leave empty to keep the one you have' : ''}
									autocomplete="off"
								/>
							</div>
							<div class="field">
								<label for="s-proxy">Sync proxy</label>
								<input
									id="s-proxy"
									class="input"
									bind:value={proxy}
									autocapitalize="off"
									spellcheck="false"
								/>
								<p class="hint">
									Browsers can’t talk to most git hosts directly: requests go through this address.
								</p>
							</div>
						</details>
					{/if}
					<div class="row"><button class="btn primary" type="submit">Save</button></div>
				</form>
			{/if}

			<form class="panel stack" onsubmit={saveLayout} aria-labelledby="layout-h">
				<h2 id="layout-h">Where things are</h2>
				<div class="row two">
					<div class="field">
						<label for="s-roam">org-roam directory</label>
						<input id="s-roam" class="input" bind:value={roamDir} placeholder="Repository root" />
					</div>
					<div class="field">
						<label for="s-daily">Dailies directory</label>
						<input id="s-daily" class="input" bind:value={dailyDir} />
					</div>
				</div>
				<div class="field">
					<label for="s-format">Daily file names</label>
					<select id="s-format" class="input" bind:value={dailyFormat}>
						<option value="YYYY-MM-DD">2026-10-20.org (org-roam default)</option>
						<option value="YYYYMMDD">20261020.org</option>
					</select>
				</div>
				<div class="field">
					<label for="s-images">Pictures folder</label>
					<input id="s-images" class="input" bind:value={imageDir} placeholder="Vault root" />
					<p class="hint">
						Pictures you add are saved here, linked from the note with a relative <code>file:</code> link.
					</p>
				</div>

				<div class="row"><button class="btn primary" type="submit">Save layout</button></div>
			</form>

			{#key vault.id}<ResyncPanel />{/key}

			<section class="panel stack" aria-labelledby="danger-h">
				<h2 id="danger-h">Remove from this browser</h2>
				<p class="hint">
					{vault.cloud
						? `Deletes this browser's copy. The folder in ${serviceLabel(vault.cloud)} is not affected`
						: vault.kind === 'folder'
							? 'Forgets the folder here. Nothing in it is deleted'
							: 'Deletes the local clone and index. The remote repository is not affected'}{app.unsynced
						? `, but your ${app.unsynced} unsynced ${app.unsynced === 1 ? 'change' : 'changes'} will be lost`
						: ''}.
				</p>
				<div class="row">
					<button
						type="button"
						class="btn danger"
						onclick={async () => {
							if (confirm(`Remove ${vault.name} from this browser?`)) {
								await app.removeVault(vault.id);
								router.go(href.home());
							}
						}}
					>
						<Icon name="trash" size={15} /> Remove vault
					</button>
				</div>
			</section>
		{/if}

		{#if !vault}
			<p class="hint">
				The demo vault has no connection or layout to change. <a href={href.vaults()}
					>Open your own vault</a
				> to set one up.
			</p>
		{/if}
	{:else}
		<section class="panel stack" aria-labelledby="transfer-h">
			<h2 id="transfer-h">Settings file</h2>
			{#key app.activeId}<SettingsTransfer />{/key}
		</section>
		<section class="panel stack" aria-labelledby="about-h">
			<h2 id="about-h">About Mycelium</h2>
			<p class="hint">
				Mycelium is free software: you can redistribute it and change it under the terms of the GNU
				General Public License, version 3 or (at your option) any later version. It comes with no
				warranty.
			</p>
			<p class="about-links">
				<a href="https://github.com/jackhale98/mycelium-web" rel="noopener noreferrer"
					>Source code</a
				>
				<a href="https://www.gnu.org/licenses/gpl-3.0.html" rel="noopener noreferrer">GNU GPL v3</a>
				<a href={`${BASE}/third-party-licenses.txt`}>Third-party licences</a>
			</p>
			<p class="hint">Not affiliated with org-roam or the GNU Emacs project.</p>
		</section>
	{/if}
</div>

<style>
	.pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
		gap: 0.9rem;
	}
	/* Sections as tabs, wrapping so every one shows (on phones, two rows). */
	.tabs {
		position: sticky;
		top: var(--clock-h, 0px);
		z-index: 2;
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem;
		margin: 0 0 1.25rem;
		padding: 0.5rem 0;
		border-bottom: 1px solid var(--border);
		background: var(--bg);
	}
	/* Each section a card that stands apart from the page and its neighbours,
	   its title ruled off, and its settings divided from one another. */
	.settings :global(.panel) {
		padding: 1.5rem;
		border-color: var(--border-strong);
	}
	.settings :global(.panel + .panel) {
		margin-top: 1.75rem;
	}
	.settings :global(.panel > h2) {
		margin: 0;
		padding-bottom: 0.75rem;
		border-bottom: 1px solid var(--border);
		color: var(--text);
		font-size: 1.15rem;
		font-weight: 700;
		letter-spacing: -0.005em;
	}
	.settings :global(.panel.stack) {
		gap: 1.1rem;
	}
	.settings
		:global(.panel.stack > :not(h2, .hint, .check, .saved, .notice) + :not(.hint, .btn, .saved)),
	.settings :global(.panel.stack > .hint + :is(.field, fieldset, .two, .hours, .swipe-picks)) {
		padding-top: 1.1rem;
		border-top: 1px solid var(--border);
	}
	.settings :global(.field > label),
	.settings :global(.field > .label),
	.settings :global(.field > span:first-child) {
		color: var(--text);
		font-size: 0.9rem;
		font-weight: 650;
	}
	/* Choices as wide as they need, or sharing a phone's width evenly. */
	.field .segmented {
		align-self: flex-start;
	}
	.settings :global(.panel.stack > .btn) {
		align-self: flex-start;
	}
	.more summary {
		color: var(--text-2);
		font-size: 0.88rem;
		font-weight: 600;
		cursor: pointer;
	}
	.more .field {
		margin-top: 1rem;
	}
	.facts a {
		color: var(--link);
	}
	@media (max-width: 720px) {
		.settings :global(.panel) {
			padding: 1.15rem;
		}
		.settings :global(.panel + .panel) {
			margin-top: 1.1rem;
		}
		/* Two rows of them would keep too much of a phone's screen. */
		.settings .tabs {
			position: static;
		}
		.field .segmented {
			align-self: stretch;
		}
		.field .segmented button {
			flex: 1 1 auto;
			justify-content: center;
			padding: 0 0.3rem;
			white-space: nowrap;
		}
	}
	@media (pointer: coarse) {
		.keys {
			display: none !important;
		}
		.field .segmented button {
			height: 2.5rem;
		}
		.more summary {
			padding-block: 0.6rem;
		}
	}
	@media (max-width: 720px) {
		.tabs a {
			padding: 0 0.75rem;
		}
	}
	.tabs a {
		flex: none;
		display: inline-flex;
		align-items: center;
		min-height: 2.25rem;
		padding: 0 0.9rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		color: var(--text-muted);
		font-size: 0.86rem;
		font-weight: 600;
		text-decoration: none;
	}
	.tabs a:hover {
		color: var(--text);
		background: var(--surface-2);
	}
	.tabs a[aria-current='page'] {
		border-color: var(--accent);
		background: var(--accent-soft);
		color: var(--accent-strong);
	}
	@media (pointer: coarse) {
		.tabs a {
			min-height: 2.75rem;
		}
	}
	.about-links {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem 1.2rem;
		margin: 0;
		font-size: 0.88rem;
	}
	.about-links a {
		color: var(--link);
	}
	.preview {
		margin: 0.4rem 0 0;
		font-family: var(--font-read);
		font-size: 1.1rem;
	}
	.preview .hint {
		display: block;
		font-family: var(--font-ui);
		font-size: 0.78rem;
	}
	.lede a {
		color: var(--link);
	}
	h2 {
		margin: 0;
	}
	.hint {
		margin: 0;
		color: var(--text-muted);
		font-size: 0.82rem;
	}
	/* A checkbox and its words on one line; long words wrap beside the box. */
	/* The box hangs beside the text, which wraps as one paragraph. */
	.check {
		display: block;
		padding-left: 1.7rem;
		font-size: 0.9rem;
		line-height: 1.45;
	}
	.check input {
		float: left;
		width: 1.1rem;
		height: 1.1rem;
		margin: 0.12rem 0 0 -1.7rem;
		accent-color: var(--accent);
	}
	.var {
		color: var(--text-faint);
		font-family: var(--font-mono);
		font-size: 0.72rem;
	}
	code {
		font-family: var(--font-mono);
		font-size: 0.82em;
		overflow-wrap: anywhere;
	}
	.facts {
		display: grid;
		grid-template-columns: max-content 1fr;
		gap: 0.4rem 1rem;
		margin: 0;
		font-size: 0.88rem;
	}
	.facts dt {
		color: var(--text-muted);
	}
	.facts dd {
		display: flex;
		align-items: center;
		gap: 0.3rem;
		margin: 0;
		min-width: 0;
	}
	.two {
		display: grid;
		grid-template-columns: 1fr 1fr;
		align-items: start;
	}
	@media (max-width: 560px) {
		.two {
			grid-template-columns: 1fr;
		}
	}
	.swipe-picks {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
		gap: 0.75rem;
	}
	.swipe-preview {
		display: flex;
		max-width: 22rem;
		margin: 0;
		overflow: hidden;
		border-radius: 10px;
		font-size: 0.78rem;
		font-weight: 650;
	}
	.swipe-preview span {
		flex: 1;
		padding: 0.6rem 0.4rem;
		background: var(--surface-3);
		text-align: center;
	}
	.swipe-preview .more {
		background: var(--accent);
		color: var(--on-accent);
	}
	.waiting {
		display: flex;
		flex-wrap: wrap;
		gap: 0.35rem 1rem;
		margin: 0;
		padding: 0;
		border: 0;
	}
	.waiting legend {
		margin-bottom: 0.35rem;
		font-size: 0.85rem;
		font-weight: 600;
	}
	.hours {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(9rem, 12rem));
		gap: 0.75rem;
	}
	.unit {
		display: flex;
		align-items: center;
		gap: 0.4rem;
	}
	.unit .input {
		width: 5.5rem;
	}
	.lisp {
		margin: 0;
		padding: 0.6rem 0.75rem;
		overflow-x: auto;
		border-radius: 8px;
		background: var(--code-bg);
		font-size: 0.78rem;
	}
	.ignored {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.ignored li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
	}
</style>
