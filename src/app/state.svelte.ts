/// Application state shared across views. The vault is a mutable model, so a
/// revision counter tells Svelte when derived views must recompute.
///
/// Every vault is a git repository in browser storage — the demo is a local
/// one with no remote. Edits autosave to the working tree; the person reviews
/// changes, writes a commit message, and pulls/pushes when they choose. The
/// git code loads on demand so the first paint stays light.

import { panes } from './panes.svelte';
import {
	applyChanges,
	applyQuickAdd,
	isHabit,
	makeHabit,
	unmakeHabit,
	applyTemplate,
	DEFAULT_CAPTURE_TEMPLATES,
	expandTemplate,
	shapeCapture,
	type CaptureTarget,
	type CaptureTemplate,
	changeTodoState,
	detectLogSettings,
	newNodeSource,
	parseOrg,
	parseTimestampInput,
	addSession,
	deleteSubtree,
	placeSubtree,
	sortSubtrees,
	type Moved,
	type SortKey,
	durationToMinutes,
	durationUnits,
	effortValue,
	getEntryText,
	getPlanning,
	makeTimestamp,
	withTimestamp,
	removeSession,
	setSession,
	type DurationUnits,
	parseQuickAdd,
	type HeadlineEntry,
	type QuickAdd,
	roamFileName,
	setFiletags,
	setHeadlineTags,
	setHeadlineTitle,
	headlineAt,
	archiveLocation,
	archiveSubtree,
	parentHeading,
	updateTodoCookies,
	refileAcross,
	refileWithin,
	clockCancel,
	clockIn,
	clockMillis,
	formatDuration,
	tableChanges,
	tableSource,
	type TableRow,
	clockOut,
	runningClocks,
	subtreeClockSum,
	findSearchTarget,
	parseSearchOption,
	splitLines,
	subtreeEnd,
	setEntryText,
	setPlanning,
	setPriority,
	setProperty,
	getProperty,
	joinPropertyValues,
	splitPropertyValues,
	setFileTitle,
	renameLinkDescriptions,
	extractSubtree,
	toggleCheckbox,
	setTodoKeyword,
	fileTodoKeywords,
	type KeywordConfig,
	type LogSettings,
	type OrgData,
	type PlanningKind,
	type Change,
	type RoamNode,
} from '$lib/org';
import type { FileConflict, FileStatus, LoadProgress, Workspace } from '$lib/git/workspace';
import type {
	CloudState,
	Favorite,
	KeywordTone,
	SavedAgendaView,
	VaultRecord,
} from '$lib/store/db';
import { exclusive } from '$lib/store/lock';
import type { FolderWorkspace, OutsideChange } from '$lib/vault/folder';
import type { CloudChange, CloudWorkspace } from '$lib/sync/workspace';
import { mergeText, type Resolution } from '$lib/git/merge';
import { RemoteAuthError, RemoteError, RemoteNotFound } from '$lib/sync/remote';
import { nextCheckDelay, saveDataOn } from '$lib/sync/schedule';
import {
	dailyDate,
	dailyPath,
	DEFAULT_LAYOUT,
	inVault,
	nodePath,
	type VaultLayout,
} from '$lib/vault/layout';
import { NotUtf8 } from '$lib/vault/files';
import { buildSearch } from '$lib/vault/search';
import {
	findMentions,
	linkMentionChanges,
	mentionMatcher,
	type Matcher,
	type Mention,
} from '$lib/vault/mentions';
import { Vault, type VaultCheck, type VaultFile } from '$lib/vault/vault';
import { keepLength } from './keep-length';
import { fromMinutes } from './planner';
import { demoDay, demoSources } from './demo';
import { keepBoth, saveDrafts } from './drafts';
import { folds } from './folds.svelte';
import { forgetNoted, notedEdits, putBack, Unsaved } from './unsaved';
import { href } from './router.svelte';
import { TabLink, type TabMessage } from './tabs';
import { inboxEntries, under } from './inbox';
import { slugify } from './util';

export type ThemeChoice = 'system' | 'light' | 'dark';

const THEME_KEY = 'mycelium:theme';
const TEXT_SIZE_KEY = 'mycelium:text-size';
const LINE_BREAKS_KEY = 'mycelium:line-breaks';
const HIDE_DONE_KEY = 'mycelium:hide-done';
const MENTION_MARKS_KEY = 'mycelium:mention-marks';
const MENTION_EVERY_KEY = 'mycelium:mention-every';
const EDITOR_MODE_KEY = 'mycelium:editor-mode';
/** Text-size steps, in percent of the browser's default size. */
export const TEXT_SIZES = [
	{ value: 90, label: 'Small' },
	{ value: 100, label: 'Default' },
	{ value: 112.5, label: 'Large' },
	{ value: 125, label: 'Larger' },
	{ value: 150, label: 'Largest' },
] as const;

function readTextSize(): number {
	const n = Number(readLocal(TEXT_SIZE_KEY));
	return TEXT_SIZES.some((s) => s.value === n) ? n : 100;
}
/** What a task's swipe tray can hold (before More, which always ends it). */
export const SWIPE_CHOICES = [
	'schedule',
	'note',
	'state',
	'today',
	'tomorrow',
	'clock',
	'priority',
	'refile',
	'archive',
	'delete',
] as const;
export type SwipeChoice = (typeof SWIPE_CHOICES)[number];
export const DEFAULT_SWIPE_TRAY: SwipeChoice[] = ['schedule', 'note'];
const SWIPE_TRAY_KEY = 'mycelium:swipe-tray';
const SWIPE_HINT_KEY = 'mycelium:swipe-hint';
function readSwipeTray(): SwipeChoice[] {
	const saved = (readLocal(SWIPE_TRAY_KEY) ?? '').split(',');
	const picks = saved.filter((c): c is SwipeChoice =>
		(SWIPE_CHOICES as readonly string[]).includes(c),
	);
	return picks.length === 2 ? picks : [...DEFAULT_SWIPE_TRAY];
}
type UndoIcon =
	| 'clock'
	| 'check'
	| 'calendar'
	| 'undo'
	| 'trash'
	| 'link'
	| 'flag'
	| 'alert'
	| 'list'
	| 'moveUp'
	| 'moveDown';

/** Something in the inbox: a top-level heading not yet done, with a little of its text. */
export interface InboxItem extends HeadlineEntry {
	path: string;
	excerpt: string;
}

/** Waiting states, unless Settings says otherwise: keywords like WAIT, HOLD, DELEGATED. */
const WAITING = /WAIT|HOLD|DELEG|BLOCK|PEND/i;
export const DEFAULT_WORK_HOURS = { start: '09:00', end: '18:00' };

const ACTIVE_KEY = 'mycelium:active-vault';
export const DEMO_ID = 'demo';
const DEMO_KEYWORDS: KeywordConfig = { todoKeywords: ['TODO', 'NEXT'], doneKeywords: ['DONE'] };

function readLocal(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeLocal(key: string, value: string | null) {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* storage unavailable: preference is per session */
	}
}

function readTheme(): ThemeChoice {
	const t = readLocal(THEME_KEY);
	return t === 'light' || t === 'dark' ? t : 'system';
}

/** Local date and time, as org writes them. */
export function localNow(): { date: string; time: string } {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, '0');
	return {
		date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
		time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
	};
}

/** The text of the line starting at `pos`. */
function lineTextAt(source: string, pos: number): string {
	const end = source.indexOf('\n', pos);
	return source.slice(pos, end === -1 ? source.length : end);
}

/** Where a capture landed. */
export interface CaptureResult {
	path: string;
	id: string | null;
	label: string;
}

export type SyncState =
	| { kind: 'idle' }
	| { kind: 'busy'; phase: string }
	| { kind: 'conflict'; conflicts: FileConflict[] }
	/** `review`: what's to be done about it is on the Changes page. */
	| { kind: 'error'; message: string; review?: true }
	| { kind: 'done'; message: string };

/** What a resync found (see `resync`). */
export interface Resynced extends VaultCheck {
	/** Files with changes made here that weren't listed as such. */
	edited: string[];
	/** Files that had fallen behind the last commit, put right. */
	restored: string[];
}

export interface CloudSyncStatus {
	state: 'idle' | 'syncing' | 'offline' | 'error';
	/** Files edited here and not yet uploaded. */
	pending: number;
	lastSync: number | null;
	/** Files edited both here and elsewhere, waiting for a choice. */
	conflicts?: number;
	message?: string;
}

type CloudSyncOptions = { auto?: boolean; resolutions?: Map<string, Resolution> | undefined };

/** Wait after an edit before uploading, so typing becomes one upload. */
const CLOUD_EDIT_DELAY = 2500;

export interface GitState {
	branch: string;
	/** Uncommitted changes in the working tree. */
	changes: FileStatus[];
	ahead: number;
	behind: number;
	hasRemote: boolean;
}

export interface ConnectInput {
	url: string;
	provider: VaultRecord['provider'];
	slug: string;
	branch: string | null;
	token: string;
	username: string;
	corsProxy: string | null;
	author: VaultRecord['author'];
	credentials?: VaultRecord['credentials'];
}

function demoRecord(): VaultRecord {
	return {
		id: DEMO_ID,
		name: 'Demo vault',
		provider: 'other',
		url: null,
		branch: 'main',
		corsProxy: null,
		author: { name: 'You', email: 'you@example.com' },
		credentials: null,
		layout: DEFAULT_LAYOUT,
		keywords: DEMO_KEYWORDS,
		log: {},
		createdAt: Date.now(),
		lastSync: null,
		dirty: [],
		demoDay,
	};
}

/** The vault opened last time, if it wasn't the demo: start blank and load it, never show the demo meanwhile. */
const resumeId = ((id) => (id && id !== DEMO_ID ? id : null))(readLocal(ACTIVE_KEY));

class AppState {
	vault: Vault = $state.raw(Vault.fromSources(resumeId ? {} : demoSources, DEMO_KEYWORDS));
	/** Bumped on every vault change. */
	rev = $state(0);
	theme = $state<ThemeChoice>(readTheme());
	textSize = $state<number>(readTextSize());
	/** The two buttons a task's swipe tray starts with (this device). */
	swipeTray = $state<SwipeChoice[]>(readSwipeTray());
	/** The one-time tip about swiping tasks has been seen (or a swipe made). */
	swipeHintSeen = $state(readLocal(SWIPE_HINT_KEY) === '1');
	/** A small sheet of quick choices for a heading: when, which state, which priority. */
	quickSheet = $state<{
		kind: 'schedule' | 'deadline' | 'state' | 'priority';
		path: string;
		pos: number;
	} | null>(null);

	setSwipeTray(picks: SwipeChoice[]) {
		this.swipeTray = picks.slice(0, 2);
		writeLocal(SWIPE_TRAY_KEY, this.swipeTray.join(','));
	}
	dismissSwipeHint() {
		if (this.swipeHintSeen) return;
		this.swipeHintSeen = true;
		writeLocal(SWIPE_HINT_KEY, '1');
	}
	/**
	 * Show a paragraph's line breaks as written (as Emacs shows the buffer), or
	 * join its lines into flowing text (as org's exporters do), which suits
	 * notes hard-wrapped with M-q.
	 */
	joinLines = $state(readLocal(LINE_BREAKS_KEY) === 'join');
	/** Reading view leaves out headings marked with a done keyword (and what's under them). */
	hideDone = $state(readLocal(HIDE_DONE_KEY) === '1');
	/** Underline other notes' titles in the text (link suggestions), reading and editing. */
	mentionMarks = $state(readLocal(MENTION_MARKS_KEY) !== 'off');
	/** Suggest every mention of a note, not just its first in each note. */
	mentionEvery = $state(readLocal(MENTION_EVERY_KEY) === '1');
	/** The editor hides markup away from the cursor (live preview), or shows plain source. */
	livePreview = $state(readLocal(EDITOR_MODE_KEY) !== 'source');
	paletteOpen = $state(false);
	panelOpen = $state(true);
	navOpen = $state(false);
	/** Notes open in the source editor instead of the reading view (in the focused pane's tab). */
	get editing() {
		return panes.focused.editing;
	}
	set editing(on: boolean) {
		if (on && !this.#leading()) return;
		panes.focused.editing = on;
	}

	// ------------------------------------------------------------------ other tabs

	/**
	 * Another tab is editing this vault: this one shows its changes as they're
	 * saved, and doesn't write until "Edit here" (see tabs.ts).
	 */
	follower = $state(false);
	/** When something here was refused because another tab edits the vault (for a notice). */
	tabRefused = $state(0);
	#tabs: TabLink | null = null;
	#followTimer: ReturnType<typeof setTimeout> | null = null;
	#followSince = 0;

	/** May this tab write to the vault? If not, say why (a notice with "Edit here"). */
	#leading(): boolean {
		if (!this.follower) return true;
		this.tabRefused = Date.now();
		return false;
	}

	/** Tell other tabs on this vault that it changed. */
	#announce() {
		if (this.activeId) this.#tabs?.changed(this.activeId);
	}

	#onTab(message: TabMessage) {
		if (message.vault !== this.activeId) return;
		if (message.type === 'claim' && !this.follower) {
			// Hand over: what's been typed is saved first, and the other tab told once it is.
			saveDrafts();
			this.follower = true;
			this.tabRefused = 0;
			panes.stopEditing();
			if (this.#cloudTimer) clearTimeout(this.#cloudTimer);
			void this.flush().then(() => {
				if (this.follower && this.workspace) this.workspace.passive = true;
				this.#tabs?.released(message.vault);
			});
		}
		// Reload a moment after the last change (and at least every two seconds while
		// they keep coming), so a burst of saves is read once.
		if (message.type === 'changed') {
			const now = Date.now();
			if (!this.#followTimer) this.#followSince = now;
			if (this.#followTimer) clearTimeout(this.#followTimer);
			const wait = Math.max(0, Math.min(400, this.#followSince + 2000 - now));
			this.#followTimer = setTimeout(() => {
				this.#followTimer = null;
				void this.#reloadFromStorage();
			}, wait);
		}
	}

	/** Read the open vault again from this browser's storage (what the other tab saved). */
	async #reloadFromStorage(options: { claim?: boolean } = {}) {
		const id = this.activeId;
		if (!id) return;
		// The editing tab may itself be told of a change (a sync the other tab was still
		// finishing): save first, and start over if there's more typing before it's read.
		if (!this.follower) await this.flush();
		const edits = this.#edits;
		const stale = () => this.activeId !== id || this.#edits !== edits;
		const { db } = await import('$lib/store/db');
		const record = await db().vaults.get(id);
		if (!record || this.activeId !== id) return;
		this.vaults = this.vaults.map((v) => (v.id === id ? record : v));
		let ws: Workspace | FolderWorkspace | CloudWorkspace;
		if (record.kind === 'cloud') {
			const [{ CloudWorkspace }, { CLOUD_CONFIG }] = await Promise.all([
				import('$lib/sync/workspace'),
				import('./config'),
			]);
			ws = CloudWorkspace.open(record, CLOUD_CONFIG);
		} else if (record.kind === 'folder') {
			const { FolderWorkspace } = await import('$lib/vault/folder');
			ws = await FolderWorkspace.open(record);
			if ((await ws.permission()) !== 'granted') return;
		} else {
			const { Workspace } = await import('$lib/git/workspace');
			ws = Workspace.open(record);
			ws.passive = this.follower && !options.claim;
		}
		const done = await this.#activate(ws, { quiet: true, claim: !!options.claim, stale });
		if (!done && this.activeId === id) await this.#reloadFromStorage(options);
	}

	/** "Edit here": take the vault over from the other tab, reading its latest first. */
	async editHere() {
		if (!this.follower || !this.activeId || this.takingOver) return;
		this.takingOver = true;
		try {
			// Claim first, so the other tab saves what it has and stops writing; then read that.
			await this.#tabs?.claim(this.activeId);
			await this.#reloadFromStorage({ claim: true });
		} finally {
			this.takingOver = false;
		}
	}
	/** "Edit here" was pressed: waiting for the other tab's last save. */
	takingOver = $state(false);
	/** Where the editor should put the cursor when it next opens (a heading's offset). */
	editAt = $state<number | null>(null);
	/** The heading open in the heading sheet, if any; `notes`: with the cursor in its notes. */
	headingSheet = $state<{ path: string; pos: number; notes?: boolean } | null>(null);
	/** The habit details sheet (its graph, streak and rate), for the heading at `pos`. */
	habitSheet = $state<{ path: string; pos: number } | null>(null);
	/** A note's details sheet: rename, aliases, refs, extract. */
	noteSheet = $state<{ id: string } | null>(null);
	/**
	 * The quick capture sheet: open with a template chosen, and text to start
	 * from; `date` is the day a task goes on when its text names none; `saved`
	 * runs once it's captured (closing the sheet doesn't).
	 */
	captureSheet = $state<{
		templateId?: string;
		text?: string;
		date?: string;
		saved?: () => void;
	} | null>(null);
	/** "Saved to …" after a capture, with the note to open. */
	captureNotice = $state<{ label: string; id: string | null; path: string } | null>(null);
	/** Open the new-note dialog, optionally with a title. */
	newNote = $state<{ title: string } | null>(null);

	/** The open git vault (also the demo), if any. */
	workspace: Workspace | null = $state.raw(null);
	/** The open local-folder vault, if any. */
	folder: FolderWorkspace | null = $state.raw(null);
	/** The open cloud vault (Dropbox, OneDrive, WebDAV), if any. */
	cloud: CloudWorkspace | null = $state.raw(null);
	/** Cloud sync status, for the sidebar and Changes page. */
	cloudSync = $state<CloudSyncStatus>({ state: 'idle', pending: 0, lastSync: null });
	/** A folder vault waiting for the person to grant access again (needs a click). */
	folderAccess = $state<{ id: string; name: string } | null>(null);
	vaults = $state<VaultRecord[]>([]);
	activeId = $state<string>(resumeId ?? DEMO_ID);
	layout = $state<VaultLayout>(DEFAULT_LAYOUT);
	logSettings: LogSettings = $state(detectLogSettings(Object.values(demoSources)));
	/** Non-null while a vault is being cloned or indexed. */
	loading = $state<LoadProgress | null>(resumeId ? { phase: 'Opening vault', ratio: null } : null);
	/** Cloning a new repository: shown in the Vaults form, which stays on screen so a failure keeps what was typed. */
	connecting = $state<LoadProgress | null>(null);
	loadError = $state<string | null>(null);
	sync = $state<SyncState>({ kind: 'idle' });
	/** Conflicts a pull stopped at, until they're settled ("Decide later" keeps them here). */
	unsettled = $state.raw<FileConflict[]>([]);
	/** The pull that stopped was half of a sync: push once it's settled. */
	#thenPush = false;
	git = $state<GitState>({ branch: 'main', changes: [], ahead: 0, behind: 0, hasRemote: false });
	ready = $state(false);

	#saving: Promise<void> = Promise.resolve();
	#cloudTimer: ReturnType<typeof setTimeout> | null = null;
	/** Counts edits, so a sync can tell whether any were made while it ran. */
	#edits = 0;
	#statusTimer: ReturnType<typeof setTimeout> | null = null;
	#search = $derived.by(() => {
		void this.rev;
		return buildSearch(this.vault);
	});
	#trees = new Map<string, { source: string; tree: OrgData }>();

	/** Whichever kind of vault is open. */
	get #ws(): Workspace | FolderWorkspace | CloudWorkspace | null {
		return this.workspace ?? this.folder ?? this.cloud;
	}

	get demo() {
		return this.activeId === DEMO_ID;
	}

	/** The person's vault is loaded (or the demo, if that's all there is). */
	get opened(): boolean {
		if (!this.ready) return false;
		if (this.demo) return this.vaults.every((v) => v.id === DEMO_ID);
		return this.#ws?.record.id === this.activeId;
	}

	get search() {
		return this.#search;
	}

	/** Chip colours chosen for TODO keywords in this vault. */
	get keywordTones(): Record<string, KeywordTone> {
		return this.activeVault?.keywordTones ?? {};
	}

	/**
	 * How keywords are used: headings per configured keyword, frequent
	 * heading-starting words that aren't keywords yet, and files that set
	 * their own `#+TODO:` (and so ignore the vault's keywords).
	 */
	keywordUsage() {
		void this.rev;
		const counts = new Map<string, number>();
		const words = new Map<string, number>();
		const ownFiles: string[] = [];
		const known = new Set([
			...this.vault.keywords.todoKeywords,
			...this.vault.keywords.doneKeywords,
		]);
		const re = /^\*+[ \t]+([A-Z][A-Z_-]{1,})(?=[ \t]|$)/gm;
		for (const file of this.vault.files.values()) {
			if (fileTodoKeywords(file.source)) ownFiles.push(file.path);
			for (const h of file.index.headlines)
				if (h.todo) counts.set(h.todo, (counts.get(h.todo) ?? 0) + 1);
			re.lastIndex = 0;
			for (let m = re.exec(file.source); m; m = re.exec(file.source))
				if (!known.has(m[1]!)) words.set(m[1]!, (words.get(m[1]!) ?? 0) + 1);
		}
		const candidates = [...words.entries()]
			.filter(([, n]) => n >= 2)
			.sort((a, b) => b[1] - a[1])
			.slice(0, 8);
		return { counts, candidates, ownFiles: ownFiles.sort() };
	}

	/** Save the vault's TODO keywords (and chip colours) and re-index with them. */
	async saveKeywords(keywords: KeywordConfig, tones: Record<string, KeywordTone>) {
		if (!this.#ws && this.#demoReady) await this.#demoReady;
		const ws = this.#ws;
		if (!this.#leading()) return;
		const snapshot = JSON.parse(JSON.stringify(keywords)) as KeywordConfig;
		if (ws) {
			await this.flush();
			await ws.updateRecord({ keywords: snapshot, keywordTones: { ...tones } });
			await ws.clearCache();
			this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
		}
		const sources = Object.fromEntries([...this.vault.files].map(([p, f]) => [p, f.source]));
		this.vault = Vault.fromSources(sources, snapshot);
		this.#trees.clear();
		this.rev += 1;
		this.#announce();
	}

	/**
	 * Rename keywords (old name → new) on every heading that uses them, in files
	 * that follow the vault's keywords (files with their own `#+TODO:` are left
	 * alone). All in one pass, from what each heading says now, so names can be
	 * swapped or passed along. The edits are ordinary uncommitted changes.
	 * Returns what was changed.
	 */
	renameKeywords(names: ReadonlyMap<string, string>): { files: number; headings: number } {
		let files = 0;
		let headings = 0;
		const message = `Rename TODO ${names.size === 1 ? 'keyword' : 'keywords'} ${[...names].map(([from, to]) => `${from} → ${to}`).join(', ')}`;
		for (const file of [...this.vault.files.values()]) {
			if (fileTodoKeywords(file.source)) continue;
			const heads = file.index.headlines.filter((h) => h.todo && names.has(h.todo));
			if (!heads.length) continue;
			const changes = heads.flatMap((h) =>
				setTodoKeyword(file.source, h.pos, names.get(h.todo!)!, file.index.keywords),
			);
			if (!this.#write(file.path, applyChanges(file.source, changes), message)) break;
			files += 1;
			headings += heads.length;
		}
		return { files, headings };
	}

	get activeVault(): VaultRecord | null {
		return this.vaults.find((v) => v.id === this.activeId) ?? null;
	}

	/** Things not yet pushed: uncommitted files plus local commits (or cloud uploads). */
	get unsynced(): number {
		if (this.cloud) return this.cloudSync.pending;
		return this.git.changes.length + this.git.ahead;
	}

	/** Restore the last-used vault (the demo by default). */
	async init() {
		if (typeof window !== 'undefined') this.#tabs ??= new TabLink((m) => this.#onTab(m));
		try {
			const { db } = await import('$lib/store/db');
			this.vaults = await db().vaults.toArray();
		} catch {
			this.vaults = [];
		}
		const active = readLocal(ACTIVE_KEY);
		if (active && active !== DEMO_ID && this.vaults.some((v) => v.id === active))
			// On failure (or a folder awaiting access) the vault stays blank with a notice:
			// never the demo, which would look like part of this vault.
			await this.openVault(active);
		else {
			if (resumeId) this.#showDemo();
			// The in-memory demo is on screen unless we came from another vault.
			if (this.vaults.some((v) => v.id === DEMO_ID)) await this.openDemo({ quiet: !resumeId });
			else this.#startDemo();
		}
		this.loading = null;
		this.ready = true;
		this.#watchCloud();
	}

	/** Parsed tree for a file, cached by content. */
	tree(path: string): OrgData | null {
		const file = this.vault.file(path);
		if (!file) return null;
		const cached = this.#trees.get(path);
		if (cached && cached.source === file.source) return cached.tree;
		const tree = parseOrg(file.source, file.index.keywords);
		this.#trees.set(path, { source: file.source, tree });
		return tree;
	}

	setTextSize(size: number) {
		this.textSize = size;
		writeLocal(TEXT_SIZE_KEY, size === 100 ? null : String(size));
		if (size === 100) document.documentElement.style.removeProperty('--text-scale');
		else document.documentElement.style.setProperty('--text-scale', `${size}%`);
	}

	setLivePreview(live: boolean) {
		this.livePreview = live;
		writeLocal(EDITOR_MODE_KEY, live ? null : 'source');
	}

	setMentionMarks(on: boolean) {
		this.mentionMarks = on;
		writeLocal(MENTION_MARKS_KEY, on ? null : 'off');
	}

	setMentionEvery(every: boolean) {
		this.mentionEvery = every;
		writeLocal(MENTION_EVERY_KEY, every ? '1' : null);
	}

	setHideDone(hide: boolean) {
		this.hideDone = hide;
		writeLocal(HIDE_DONE_KEY, hide ? '1' : null);
	}

	setJoinLines(join: boolean) {
		this.joinLines = join;
		writeLocal(LINE_BREAKS_KEY, join ? 'join' : null);
		if (join) document.documentElement.dataset.lineBreaks = 'join';
		else delete document.documentElement.dataset.lineBreaks;
	}

	/** Step the text size up or down (`0` resets). */
	stepTextSize(direction: -1 | 0 | 1) {
		if (direction === 0) return this.setTextSize(100);
		const i = TEXT_SIZES.findIndex((s) => s.value === this.textSize);
		const next = TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, i + direction))]!;
		this.setTextSize(next.value);
	}

	setTheme(choice: ThemeChoice) {
		this.theme = choice;
		writeLocal(THEME_KEY, choice === 'system' ? null : choice);
		if (choice === 'system') delete document.documentElement.dataset.theme;
		else document.documentElement.dataset.theme = choice;
	}

	// ------------------------------------------------------------------ vaults

	/** Open the demo: a local git repository (no remote) seeded with the demo notes. */
	/**
	 * Open the demo's stored repository. `quiet` skips the loading screen, for when the
	 * in-memory demo is already on screen: swapping pages for the loader would rebuild them
	 * and lose whatever someone had started typing.
	 */
	async openDemo(options: { quiet?: boolean } = {}) {
		try {
			await this.flush();
			const { Workspace } = await import('$lib/git/workspace');
			let existing = await this.#storedRecord(DEMO_ID);
			// Dated for another day and never touched: make it afresh, dated for today.
			if (existing && existing.demoDay !== demoDay) {
				const old = Workspace.open(existing);
				const untouched = (await old.repo.log(2)).length <= 1 && (await old.status()).length === 0;
				if (untouched) {
					await this.removeVault(DEMO_ID, false);
					existing = undefined;
				}
			}
			const ws = existing
				? Workspace.open(existing)
				: await Workspace.createLocal(demoRecord(), demoSources, 'Demo vault');
			if (!this.vaults.some((v) => v.id === DEMO_ID)) this.vaults = [...this.vaults, ws.record];
			await this.#activate(ws, options);
		} catch (e) {
			// No IndexedDB (e.g. some private windows): the demo still works in memory.
			console.warn('Demo vault falling back to memory:', e);
			this.#showDemo();
		} finally {
			this.loading = null;
		}
		writeLocal(ACTIVE_KEY, DEMO_ID);
	}

	/**
	 * A vault's record as stored now. The copy in `vaults` is as it was when last
	 * listed: opening from it would forget edits made since (uncommitted, not uploaded).
	 */
	async #storedRecord(id: string): Promise<VaultRecord | undefined> {
		const { db } = await import('$lib/store/db');
		const record = await db().vaults.get(id);
		if (record) this.vaults = this.vaults.map((v) => (v.id === id ? record : v));
		return record;
	}

	/** Put the in-memory demo on screen (the last vault is gone). */
	#showDemo() {
		this.workspace = null;
		this.folder = null;
		this.cloud = null;
		this.activeId = DEMO_ID;
		this.layout = DEFAULT_LAYOUT;
		this.vault = Vault.fromSources(demoSources, DEMO_KEYWORDS);
		this.rev += 1;
	}

	#demoReady: Promise<void> | null = null;

	/**
	 * First visit: the in-memory demo is already on screen, so build its git
	 * repository when the browser is idle instead of during startup.
	 */
	#startDemo() {
		writeLocal(ACTIVE_KEY, DEMO_ID);
		const idle = (cb: () => void) =>
			'requestIdleCallback' in window
				? requestIdleCallback(cb, { timeout: 4000 })
				: setTimeout(cb, 1200);
		this.#demoReady = new Promise<void>((resolve) =>
			idle(() => void this.#attachDemo().finally(resolve)),
		);
	}

	async #attachDemo() {
		try {
			const { Workspace } = await import('$lib/git/workspace');
			const ws = await Workspace.createLocal(demoRecord(), demoSources, 'Demo vault');
			this.vaults = [...this.vaults.filter((v) => v.id !== DEMO_ID), ws.record];
			if (this.activeId !== DEMO_ID || this.#ws) return;
			// Keep anything edited while the repository was being built.
			const changes: { path: string; source: string | null }[] = [];
			for (const [path, file] of this.vault.files)
				if (demoSources[path] !== file.source) changes.push({ path, source: file.source });
			for (const path of Object.keys(demoSources))
				if (!this.vault.file(path)) changes.push({ path, source: null });
			if (changes.length) await ws.save(changes);
			this.workspace = ws;
			this.layout = ws.record.layout;
			await this.refreshGit();
		} catch (e) {
			console.warn('Demo vault stays in memory:', e);
		}
	}

	/** Throw the demo away and start it fresh. */
	async resetDemo() {
		const demo = this.vaults.find((v) => v.id === DEMO_ID);
		if (demo) await this.removeVault(DEMO_ID, false);
		await this.openDemo();
	}

	async openVault(id: string) {
		if (id === DEMO_ID) return this.openDemo();
		if (!this.vaults.some((v) => v.id === id)) return;
		this.loadError = null;
		this.folderAccess = null;
		this.loading = { phase: 'Opening vault', ratio: null };
		try {
			await this.flush();
			const record = await this.#storedRecord(id);
			if (!record) throw new Error('This vault is no longer in this browser.');
			if (record.kind === 'cloud') {
				const [{ CloudWorkspace }, { CLOUD_CONFIG }] = await Promise.all([
					import('$lib/sync/workspace'),
					import('./config'),
				]);
				await this.#activate(CloudWorkspace.open(record, CLOUD_CONFIG));
				return;
			}
			if (record.kind === 'folder') {
				const { FolderWorkspace } = await import('$lib/vault/folder');
				const ws = await FolderWorkspace.open(record);
				if ((await ws.permission()) !== 'granted') {
					// Browsers only re-grant folder access from a click.
					this.folderAccess = { id, name: record.name };
					return;
				}
				await this.#activate(ws);
				return;
			}
			const { Workspace } = await import('$lib/git/workspace');
			await this.#activate(Workspace.open(record));
		} catch (e) {
			this.loadError = e instanceof Error ? e.message : String(e);
		} finally {
			this.loading = null;
		}
	}

	/** Clone a repository as a new vault and switch to it. */
	async connect(input: ConnectInput): Promise<boolean> {
		this.loadError = null;
		this.connecting = { phase: 'Connecting', ratio: null };
		try {
			const { Workspace } = await import('$lib/git/workspace');
			const record: VaultRecord = {
				id: crypto.randomUUID(),
				name: input.slug,
				provider: input.provider,
				url: input.url,
				branch: input.branch,
				corsProxy: input.corsProxy,
				author: input.author,
				credentials:
					input.credentials ??
					(input.token ? { token: input.token, username: input.username || undefined } : null),
				layout: DEFAULT_LAYOUT,
				keywords: DEMO_KEYWORDS,
				log: {},
				createdAt: Date.now(),
				lastSync: Date.now(),
				dirty: [],
			};
			const ws = await Workspace.create(
				record,
				(p) => (this.connecting = { ...p, phase: `Cloning · ${p.phase}` }),
			);
			this.connecting = null;
			this.vaults = [...this.vaults.filter((v) => v.id !== ws.record.id), ws.record];
			await this.#activate(ws);
			return true;
		} catch (e) {
			this.loadError = describeGitError(e);
			return false;
		} finally {
			this.connecting = null;
			this.loading = null;
		}
	}

	/** Ask again for access to a folder vault (call from a click). */
	async grantFolder() {
		const pending = this.folderAccess;
		const record = pending && (await this.#storedRecord(pending.id));
		if (!record) return;
		const { FolderWorkspace } = await import('$lib/vault/folder');
		const ws = await FolderWorkspace.open(record);
		if (!(await ws.requestAccess())) return;
		this.folderAccess = null;
		this.loading = { phase: 'Opening folder', ratio: null };
		try {
			await this.#activate(ws);
		} catch (e) {
			this.loadError = e instanceof Error ? e.message : String(e);
		} finally {
			this.loading = null;
		}
	}

	/** Pick a folder on this computer and open it as a vault. */
	async openFolder(): Promise<boolean> {
		const { FolderWorkspace, pickFolder } = await import('$lib/vault/folder');
		const handle = await pickFolder();
		if (!handle) return false;
		this.loadError = null;
		this.loading = { phase: 'Reading folder', ratio: null };
		try {
			const record: VaultRecord = {
				id: crypto.randomUUID(),
				name: handle.name,
				kind: 'folder',
				provider: 'other',
				url: null,
				branch: null,
				corsProxy: null,
				author: { name: '', email: '' },
				credentials: null,
				layout: DEFAULT_LAYOUT,
				keywords: DEMO_KEYWORDS,
				log: {},
				createdAt: Date.now(),
				lastSync: null,
			};
			const ws = await FolderWorkspace.create(record, handle);
			this.vaults = [...this.vaults, ws.record];
			await this.#activate(ws);
			return true;
		} catch (e) {
			this.loadError = e instanceof Error ? e.message : String(e);
			return false;
		} finally {
			this.loading = null;
		}
	}

	/** Pick up edits made to a folder vault outside the app (on returning to it). */
	refreshFolder(): Promise<void> {
		// Coming back is announced more than once (visible, focus): one look will do.
		this.#folderCheck ??= this.#refreshFolder().finally(() => (this.#folderCheck = null));
		return this.#folderCheck;
	}
	#folderCheck: Promise<void> | null = null;

	async #refreshFolder() {
		const ws = this.folder;
		if (!ws || (await ws.permission()) !== 'granted') return;
		// If something changed, it may still be changing (a branch being checked out):
		// look again until all is quiet.
		for (let looks = 0; looks < 30; looks++) {
			await this.flush();
			if (!this.#takeOutside(ws, await ws.outside())) return;
			if (await ws.relocate()) await this.#activate(ws, { quiet: true, claim: false });
			await new Promise((r) => setTimeout(r, 1000));
			if (this.folder !== ws) return;
		}
	}

	/** Stop watching the open folder. */
	#unwatch: (() => void) | null = null;

	/** Notice changes in a folder vault while the app is open beside Emacs or a terminal. */
	#watchFolder(ws: Workspace | FolderWorkspace | CloudWorkspace) {
		this.#unwatch?.();
		this.#unwatch = null;
		if (ws.kind !== 'folder') return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const stop = ws.watch(() => {
			clearTimeout(timer);
			// A look already under way may have missed this change.
			timer = setTimeout(() => {
				void Promise.resolve(this.#folderCheck).finally(() => this.refreshFolder());
			}, 500);
		});
		this.#unwatch = () => {
			clearTimeout(timer);
			stop();
		};
	}

	/**
	 * Show changes found on disk. A note edited here since then isn't touched:
	 * saving it merges the two (see FolderWorkspace). Returns whether any were taken.
	 */
	#takeOutside(ws: FolderWorkspace, changes: OutsideChange[]): boolean {
		if (this.folder !== ws) return false;
		const taken = changes.filter((c) => (this.vault.file(c.path)?.source ?? null) === c.was);
		for (const c of taken) ws.accept(c);
		const shown = taken.filter((c) => inVault(this.layout, c.path));
		if (shown.length) this.#takeIn(shown);
		const both = changes.find((c) => c.copy);
		if (both)
			this.sync = {
				kind: 'error',
				message: `${both.path} was changed outside Mycelium in the same place you edited it. Your version is saved; the other one is next to it, as ${both.copy!.split('/').pop()}.`,
			};
		return taken.length > 0;
	}

	async #activate(
		ws: Workspace | FolderWorkspace | CloudWorkspace,
		options: {
			quiet?: boolean;
			claim?: boolean;
			stale?: () => boolean;
			/** Told how it's going, in place of the loading screen. */
			progress?: (p: LoadProgress) => void;
		} = {},
	): Promise<boolean> {
		// Opening a vault (not just reading it again for another tab) makes this the
		// tab that edits it.
		const claim = options.claim !== false;
		const handover = claim ? this.#tabs?.claim(ws.record.id) : undefined;
		// Vaults saved with the public test proxy move to this site's own worker, so
		// their tokens no longer pass through a third party.
		if (ws.kind === 'git') {
			const { DEFAULT_GIT_PROXY, PUBLIC_TEST_PROXY } = await import('./config');
			const proxy = ws.record.corsProxy?.replace(/\/$/, '');
			if (proxy === PUBLIC_TEST_PROXY && DEFAULT_GIT_PROXY !== PUBLIC_TEST_PROXY) {
				await ws.updateRecord({ corsProxy: DEFAULT_GIT_PROXY });
				this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
			}
		}
		const files = await ws.load((p) => {
			if (options.progress) options.progress(p);
			else if (!options.quiet) this.loading = p;
		});
		if (options.stale?.()) return false;
		this.#dropUrls();
		this.workspace = ws.kind === 'git' ? ws : null;
		this.folder = ws.kind === 'folder' ? ws : null;
		this.cloud = ws.kind === 'cloud' ? ws : null;
		if (ws.kind === 'folder') ws.onOutside = (change) => void this.#takeOutside(ws, [change]);
		this.#watchFolder(ws);
		this.cloudSync = {
			state: 'idle',
			pending: ws.kind === 'cloud' ? ws.pending.length : 0,
			lastSync: ws.record.lastSync,
		};
		if (this.activeId !== ws.record.id) {
			this.#cloudHold = 0;
			this.#unsaved.clear();
			this.#restored = '';
		}
		this.activeId = ws.record.id;
		this.layout = ws.record.layout;
		this.vault = Vault.fromIndexed(files, ws.record.keywords);
		this.logSettings = { ...detectLogSettings(files.map((f) => f.source)), ...ws.record.log };
		this.#trees.clear();
		this.sync = { kind: 'idle' };
		writeLocal(ACTIVE_KEY, ws.record.id);
		this.rev += 1;
		if (claim) {
			this.follower = false;
			// Again, for a tab that opened it at the same time and didn't have it yet.
			void this.#tabs?.claim(ws.record.id);
			await this.#restoreUnsaved(ws);
		}
		// A tab that had this vault was still saving: read what it wrote.
		void handover?.then((late) => {
			if (late && this.activeId === ws.record.id && !this.follower) void this.#reloadFromStorage();
		});
		await this.refreshGit();
		if (ws.kind === 'cloud' && !this.follower) this.#queueCloudSync(0);
		return true;
	}

	/** Files came in from outside the app (a pull, a sync, another program): show them. */
	#takeIn(changes: { path: string; source: string | null }[]): VaultFile[] {
		const files = this.vault.apply(changes);
		for (const { path } of changes) this.#unsaved.forget(path);
		// How done tasks are logged goes by what the notes do, unless Settings says.
		const sources = [...this.vault.files.values()].map((f) => f.source);
		this.logSettings = { ...detectLogSettings(sources), ...this.#ws?.record.log };
		this.rev += 1;
		return files;
	}

	/**
	 * Read the vault again now that its files are others (another branch's, say).
	 * `before` is what they said here when that began: anything typed since was
	 * saved over them, so it's put together with what's there instead.
	 */
	async #readAgain(ws: Workspace, before: ReadonlyMap<string, string>) {
		const progress = ({ phase }: LoadProgress) => (this.sync = { kind: 'busy', phase });
		let typed: VaultFile[];
		let edits: number;
		do {
			await this.flush();
			edits = this.#edits;
			typed = [...this.vault.files.values()].filter((f) => f.source !== before.get(f.path));
		} while (
			!(await this.#activate(ws, { claim: false, progress, stale: () => this.#edits !== edits }))
		);
		for (const { path, source } of typed) {
			const { before: there } = await ws.diff(path);
			if (there !== null)
				this.#write(path, keepBoth(before.get(path) ?? '', source, there), 'Merge what was typed');
		}
	}

	/**
	 * Build the notes database afresh from the files, for when links, backlinks,
	 * search or the graph look wrong (org-roam's `org-roam-db-sync`, but always from
	 * nothing). Notes and unsaved work stay as they are; files that had got out of
	 * step with git or the cloud are put right. `null` if it couldn't be done now.
	 */
	async resync(progress?: (p: LoadProgress) => void): Promise<Resynced | null> {
		if (!this.#ws && this.#demoReady) await this.#demoReady;
		const ws = this.#ws;
		if (!ws || this.sync.kind === 'busy' || !this.#leading()) return null;
		const busy = (p: LoadProgress) => {
			this.sync = { kind: 'busy', phase: p.phase };
			progress?.(p);
		};
		try {
			this.sync = { kind: 'busy', phase: 'Checking files' };
			progress?.({ phase: 'Checking files', ratio: null });
			await this.flush();
			// Anything that couldn't be saved is only here: it's put back at the end.
			this.#unsaved.note(ws.record.id);
			const { edited, restored = [] }: { edited: string[]; restored?: string[] } =
				await ws.resync();
			if (this.#ws !== ws) return null;
			await this.#activate(ws, { claim: false, progress: busy });
			await this.#restoreUnsaved(ws);
			this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
			this.#announce();
			if (ws.kind === 'cloud') await this.syncCloud();
			else this.sync = { kind: 'done', message: 'Database resynced' };
			return { edited, restored, ...this.vault.check() };
		} catch (e) {
			this.sync = { kind: 'error', message: `Couldn’t resync: ${describeGitError(e)}` };
			return null;
		} finally {
			if (this.sync.kind === 'busy') this.sync = { kind: 'idle' };
		}
	}

	async updateVault(patch: Partial<VaultRecord>) {
		// The demo's repository may still be being built (first visit): wait for it
		// rather than dropping the change.
		if (!this.#ws && this.#demoReady) await this.#demoReady;
		const ws = this.#ws;
		if (!ws || !this.#leading()) return;
		await this.flush();
		// A folder set by hand is the one to keep to (see FolderWorkspace.relocate).
		if (patch.layout && ws.kind === 'folder') patch = { ...patch, layouts: {} };
		await ws.updateRecord(patch);
		this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
		if (patch.keywords) await ws.clearCache();
		if (patch.layout || patch.keywords) await this.openVault(ws.record.id);
		if (patch.log) this.logSettings = { ...this.logSettings, ...patch.log };
		this.#announce();
	}

	/** Save, rename or delete named agenda views for the open vault. */
	async saveAgendaViews(views: SavedAgendaView[]) {
		await this.updateVault({ agendaViews: $state.snapshot(views) as SavedAgendaView[] });
	}

	// ------------------------------------------------------------------ favorites

	/** The vault's favorites in order. No `href`: not in these files now (another branch has it). */
	favorites = $derived.by((): (Favorite & { href?: string })[] => {
		void this.rev;
		return (this.activeVault?.favorites ?? []).map(({ key, title }) => {
			const at = key.slice(key.indexOf(':') + 1);
			const file = key.startsWith('file:') ? this.vault.file(at) : null;
			const node = key.startsWith('id:') ? this.vault.node(at) : this.vault.fileNode(at);
			if (node) return { key, title: node.title, href: this.nodeHref(node) };
			if (file) return { key, title: file.index.title ?? title, href: href.file(at) };
			return { key, title };
		});
	});

	/** What a note or file may be kept under: a file's own note goes by both. */
	#favoriteKeys(path: string, node: RoamNode | null): string[] {
		const id = node && this.vault.node(node.id) === node ? [`id:${node.id}`] : [];
		return node?.level ? id : [...id, `file:${path}`];
	}

	isFavorite(path: string, node: RoamNode | null): boolean {
		const keys = this.#favoriteKeys(path, node);
		return !!this.activeVault?.favorites?.some((f) => keys.includes(f.key));
	}

	toggleFavorite(path: string, node: RoamNode | null) {
		const keys = this.#favoriteKeys(path, node);
		const title =
			node?.title ?? this.vault.file(path)?.index.title ?? path.split('/').pop() ?? path;
		return this.#updateFavorites((list) => {
			const rest = list.filter((f) => !keys.includes(f.key));
			return rest.length < list.length || !keys[0] ? rest : [...rest, { key: keys[0], title }];
		});
	}

	removeFavorite(key: string) {
		return this.#updateFavorites((list) => list.filter((f) => f.key !== key));
	}

	moveFavorite(key: string, by: -1 | 1) {
		return this.#updateFavorites((list) => {
			const from = list.findIndex((f) => f.key === key);
			const to = from + by;
			if (from < 0 || to < 0 || to >= list.length) return list;
			return list.with(from, list[to]!).with(to, list[from]!);
		});
	}

	#favoritesSaved: Promise<void> = Promise.resolve();
	/** One change after another: quick taps each count. */
	#updateFavorites(change: (list: Favorite[]) => Favorite[]): Promise<void> {
		const id = this.activeId;
		const run = async () => {
			if (this.activeId !== id) return;
			const now = $state.snapshot(this.activeVault?.favorites ?? []) as Favorite[];
			await this.updateVault({ favorites: change(now) });
		};
		return (this.#favoritesSaved = this.#favoritesSaved.then(run, run));
	}

	/** Remove a vault's local copy. Uncommitted and unpushed work is lost; the remote is untouched. */
	async removeVault(id: string, reopen = true) {
		const record = this.vaults.find((v) => v.id === id);
		if (!record) return;
		if (this.activeId === id) await this.flush();
		if (record.kind === 'cloud') {
			const { CloudWorkspace } = await import('$lib/sync/workspace');
			const ws =
				this.cloud?.record.id === id
					? this.cloud
					: CloudWorkspace.open($state.snapshot(record) as VaultRecord, {});
			await ws.destroy();
			if (this.cloud?.record.id === id) this.cloud = null;
		} else if (record.kind === 'folder') {
			const { FolderWorkspace } = await import('$lib/vault/folder');
			const ws =
				this.folder?.record.id === id
					? this.folder
					: await FolderWorkspace.open($state.snapshot(record) as VaultRecord).catch(() => null);
			if (ws) await ws.destroy();
			else {
				const { db } = await import('$lib/store/db');
				await db().vaults.delete(id);
			}
			if (this.folder?.record.id === id) this.folder = null;
		} else {
			const { Workspace } = await import('$lib/git/workspace');
			const ws =
				this.workspace?.record.id === id
					? this.workspace
					: Workspace.open($state.snapshot(record) as VaultRecord);
			await ws.destroy();
		}
		if (this.folderAccess?.id === id) this.folderAccess = null;
		this.vaults = this.vaults.filter((v) => v.id !== id);
		if (this.activeId === id && reopen) await this.openDemo();
	}

	// ------------------------------------------------------------------ edits

	/** May this tab change the vault? If another one edits it, the banner says so. */
	mayEdit(): boolean {
		return this.#leading();
	}

	/**
	 * Apply a new file text: update the model now, autosave to the working
	 * tree in the background (and commit, if the vault auto-commits). False,
	 * with nothing changed, when another tab is editing this vault.
	 */
	#write(
		path: string,
		text: string | null,
		message: string,
		options: { inVault?: boolean; was?: string | null } = {},
	): boolean {
		if (!this.#leading() || this.#notUtf8(path)) return false;
		const was = this.vault.file(path)?.source ?? options.was ?? null;
		const saved = this.#unsaved.add(path, was, text, options.inVault);
		// Files beside the notes (archives) are saved but not indexed as notes.
		const [file] = options.inVault === false ? [] : this.vault.apply([{ path, source: text }]);
		this.#edits += 1;
		this.rev += 1;
		const ws = this.#ws;
		if (!ws) {
			// The demo's repository is still being built: save once it exists.
			const ready = this.#demoReady;
			if (ready)
				this.#saving = this.#saving
					.then(() => ready)
					.then(async () => {
						await this.workspace?.save([{ path, source: text, ...(file ? { file } : {}) }]);
						saved();
						this.#scheduleStatus();
					})
					.catch(() => undefined);
			return true;
		}
		this.#saving = this.#saving
			.then(async () => {
				await ws.save([{ path, source: text, ...(file ? { file } : {}) }]);
				// The git storage writes its list of files a little after the files.
				if (ws.kind === 'git') setTimeout(saved, 1500);
				else saved();
				if (ws.kind === 'git' && ws.record.autoCommit) await ws.commit([path], message);
				this.#announce();
				if (ws.kind === 'cloud') {
					this.#cloudQuiet = 0;
					this.cloudSync = { ...this.cloudSync, pending: ws.pending.length };
					this.#queueCloudSync(CLOUD_EDIT_DELAY);
				}
				this.#scheduleStatus();
			})
			.catch((e) => {
				this.sync = { kind: 'error', message: `Could not save ${path}: ${describeGitError(e)}` };
			});
		return true;
	}

	/** Change a file's text; false if it couldn't be (no change to make is fine). */
	#edit(path: string, changes: (source: string) => Change[], message: string): boolean {
		const file = this.vault.file(path);
		if (!file) return false;
		const next = applyChanges(file.source, changes(file.source));
		return next === file.source || this.#write(path, next, message);
	}

	/**
	 * Where a new note goes: org-roam's timestamped name. Its time moves on a
	 * second at a time past notes already there (two made at once).
	 */
	#newNotePath(title: string): string {
		const at = new Date();
		for (;;) {
			const path = nodePath(this.layout, roamFileName(slugify(title) || 'note', at));
			if (!this.vault.file(path)) return path;
			at.setSeconds(at.getSeconds() + 1);
		}
	}

	// ------------------------------------------------------------------ links

	/**
	 * Where a link to a vault file goes, with an optional org search option
	 * (`*Heading`, `#custom-id`, `target`). A search that lands exactly on a
	 * heading that is itself a node opens that node; otherwise the page that
	 * holds the target opens and scrolls to it. `null` if the file isn't here.
	 */
	linkTarget(path: string, search: string | null): { href: string; title: string } | null {
		const file = this.vault.file(path);
		if (!file) return null;
		const nodes = file.index.nodes;
		const fileNode = nodes.find((n) => n.level === 0);
		const fallback = fileNode ?? null;
		if (!search) {
			return fallback
				? { href: href.node(fallback.id), title: fallback.title }
				: { href: href.file(path), title: file.index.title || path };
		}
		const at = findSearchTarget(file.source, parseSearchOption(search), file.index.keywords);
		const label = search.replace(/^[*#]/, '');
		if (at === null)
			return fallback
				? { href: href.node(fallback.id, search), title: label }
				: { href: href.file(path, search), title: label };
		// The deepest heading node whose subtree holds the target.
		const lines = splitLines(file.source);
		let owner = fallback;
		for (const n of nodes) {
			if (n.level === 0 || n.pos > at) continue;
			const h = headlineAt(file.source, n.pos, file.index.keywords, lines);
			if (h && subtreeEnd(lines, h) > at && (!owner || owner.level < n.level)) owner = n;
		}
		if (owner && owner.level > 0 && owner.pos === at)
			return { href: href.node(owner.id), title: owner.title };
		return owner
			? { href: href.node(owner.id, search), title: label }
			: { href: href.file(path, search), title: label };
	}

	/** Where a note's own page is: a second one with the same ID only has its file's. */
	nodeHref(node: RoamNode): string {
		if (this.vault.node(node.id) === node) return href.node(node.id);
		const top = this.vault.fileNode(node.file);
		return top && this.vault.node(top.id) === top ? href.node(top.id) : href.file(node.file);
	}

	/** Give a note or heading an ID of its own, where another one has the same. */
	renewId(node: RoamNode) {
		const file = this.vault.file(node.file);
		if (!file) return;
		const at = node.level ? node.pos : null;
		this.#edit(
			node.file,
			(s) => setProperty(s, at, 'ID', crypto.randomUUID(), file.index.keywords),
			`New ID for ${node.title}`,
		);
	}

	// ------------------------------------------------------------------ files

	#urls = new Map<string, Promise<string | null>>();
	/** Changes when files behind `fileUrl` do. */
	urlsRev = $state(0);

	/** A text file from the vault's storage (notes first, then any file), or `null`. */
	async readText(path: string): Promise<string | null> {
		const note = this.vault.file(path);
		if (note) return note.source;
		const ws = this.#ws;
		return ws ? ws.readText(path).catch(() => null) : null;
	}

	/**
	 * A displayable URL for a vault file (an image or attachment), or `null`
	 * if it isn't there (or, for a cloud vault, can't be fetched right now).
	 */
	fileUrl(path: string): Promise<string | null> {
		const key = `${this.activeId}\u0000${path}`;
		let hit = this.#urls.get(key);
		if (!hit) {
			const ws = this.#ws;
			hit = (async () => {
				const bytes = ws ? await ws.readBytes(path).catch(() => null) : null;
				if (!bytes) {
					this.#urls.delete(key);
					return null;
				}
				const { mediaType } = await import('$lib/vault/files');
				return URL.createObjectURL(
					new Blob([bytes as unknown as BlobPart], { type: mediaType(path) }),
				);
			})();
			this.#urls.set(key, hit);
		}
		return hit;
	}

	/** Forget cached file URLs (another vault opened, or a file replaced). */
	#dropUrls(path?: string) {
		for (const [key, url] of this.#urls) {
			if (path && !key.endsWith(`\u0000${path}`)) continue;
			void url.then((u) => u && URL.revokeObjectURL(u));
			this.#urls.delete(key);
		}
		this.urlsRev += 1;
	}

	/** Resolves once every pending autosave has been written. */
	flush(): Promise<void> {
		saveDrafts();
		return this.#saving;
	}

	#unsaved = new Unsaved();
	/** The vault whose note of unsaved edits has been put back, so it can go once all is saved. */
	#restored = '';

	/** The page is hidden or closing: save, noting first what a closing page has no time for. */
	async leave() {
		const vault = this.activeId;
		saveDrafts();
		this.#unsaved.note(vault);
		const edits = this.#edits;
		await this.flush();
		await this.workspace?.repo.flush();
		// Another tab's note, or one not put back yet, stays.
		if (this.activeId !== vault || this.follower || this.#restored !== vault) return;
		if (this.#edits === edits && this.sync.kind !== 'error') this.#unsaved.clear();
		if (!this.#unsaved.size) forgetNoted(vault);
	}

	/** Put back what was typed as the page closed, if it wasn't saved in time. */
	async #restoreUnsaved(ws: Workspace | FolderWorkspace | CloudWorkspace) {
		const vault = ws.record.id;
		const noted = notedEdits(vault);
		for (const edit of noted) {
			const stored = edit.inVault ? null : await ws.readText(edit.path).catch(() => undefined);
			if (this.activeId !== vault || this.follower) return;
			if (stored === undefined) continue; // can't be read: never written over
			const now = this.vault.file(edit.path)?.source ?? stored;
			const text = putBack(edit, now);
			if (text !== null)
				this.#write(edit.path, text, `Edit ${this.#title(edit.path)}`, {
					inVault: edit.inVault,
					was: now,
				});
		}
		this.#restored = vault;
		if (noted.length) await this.leave();
	}

	/** Replace a file's text (the source editor; it sends only what changed). */
	setSource(path: string, text: string) {
		const file = this.vault.file(path);
		if (!file || file.source === text) return;
		this.#write(path, text, `Edit ${this.#title(path)}`);
	}

	dailyPath(date: string): string {
		return dailyPath(this.layout, date);
	}

	/** Daily note dates present in the vault, newest first. */
	get dailies(): string[] {
		void this.rev;
		return [...this.vault.files.keys()]
			.map((p) => dailyDate(this.layout, p))
			.filter((d): d is string => d !== null)
			.sort()
			.reverse();
	}

	isDaily(path: string): boolean {
		return dailyDate(this.layout, path) !== null;
	}

	/** Create the daily note for `date` if missing; returns its node id (null if it couldn't be). */
	ensureDaily(date: string): string | null {
		const path = this.dailyPath(date);
		if (!this.vault.file(path))
			this.#write(path, newNodeSource(date, crypto.randomUUID()), `Create daily note ${date}`);
		return this.vault.fileNode(path)?.id ?? null;
	}

	/**
	 * Create a new node file the way org-roam's default template does:
	 * `%<%Y%m%d%H%M%S>-${slug}.org` with an `:ID:` drawer and `#+title:`.
	 * Returns its id (an existing node with that title is reused), or null if
	 * it couldn't be made.
	 */
	createNode(title: string, tags: string[] = []): string | null {
		const clean = title.replace(/\s+/g, ' ').trim();
		if (!clean) return null;
		const existing = this.vault.titles.get(clean.toLowerCase());
		if (existing) return existing;
		const id = crypto.randomUUID();
		const source = newNodeSource(clean, id, { filetags: tags });
		return this.#write(this.#newNotePath(clean), source, `Create ${clean}`) ? id : null;
	}

	/** This vault's capture templates (Mycelium's defaults until it has its own). */
	get captureTemplates(): CaptureTemplate[] {
		return this.activeVault?.captureTemplates ?? DEFAULT_CAPTURE_TEMPLATES;
	}

	async saveCaptureTemplates(templates: CaptureTemplate[] | null) {
		await this.updateVault({
			captureTemplates: templates ? ($state.snapshot(templates) as CaptureTemplate[]) : undefined,
		});
	}

	/** This vault's settings (and this browser's appearance) as a settings file. */
	async settingsFile(): Promise<string> {
		const { exportSettings, serializeSettings } = await import('./settings-file');
		const record = this.activeVault;
		return serializeSettings(
			exportSettings({
				theme: this.theme,
				textSize: this.textSize,
				keywords: this.vault.keywords,
				keywordTones: record?.keywordTones,
				log: record?.log,
				autoCommit: record?.autoCommit,
				captureTemplates: $state.snapshot(this.captureTemplates) as CaptureTemplate[],
				agendaViews: record?.agendaViews,
				stuckProjects: record?.stuckProjects,
				favorites: record?.favorites,
				layout: this.layout,
			}),
		);
	}

	/** Apply the chosen sections of an imported settings file to this vault. */
	async importSettings(
		file: import('./settings-file').SettingsFile,
		sections: Set<import('./settings-file').SettingsSection>,
	) {
		const { workflowKeywords } = await import('./settings-file');
		if (!this.#leading()) throw new Error('another tab is editing this vault.');
		// Plain data: IndexedDB can't store reactive proxies.
		file = $state.snapshot(file) as typeof file;
		if (sections.has('appearance') && file.appearance) {
			if (file.appearance.theme) this.setTheme(file.appearance.theme);
			if (file.appearance.textSize) this.setTextSize(file.appearance.textSize);
		}
		const patch: Partial<VaultRecord> = {};
		if (sections.has('workflow') && file.workflow) {
			patch.keywords = workflowKeywords(file)!;
			if (file.workflow.tones) patch.keywordTones = file.workflow.tones;
			if (file.workflow.log) patch.log = file.workflow.log;
			if (file.workflow.autoCommit !== undefined) patch.autoCommit = file.workflow.autoCommit;
		}
		if (sections.has('capture') && file.capture) patch.captureTemplates = file.capture.templates;
		if (sections.has('agenda') && file.agenda) {
			patch.agendaViews = file.agenda.views;
			if (file.agenda.stuck) patch.stuckProjects = file.agenda.stuck;
		}
		if (sections.has('favorites') && file.favorites) patch.favorites = file.favorites;
		if (sections.has('layout') && file.layout) patch.layout = file.layout;
		if (Object.keys(patch).length) await this.updateVault(patch);
	}

	/** Quick capture with the first template (the home page's box). */
	capture(text: string): CaptureResult | null {
		const template = this.captureTemplates[0];
		return template ? this.captureWith(template, { text }) : null;
	}

	/**
	 * Read a quick-add line. `keep` names parts (by their words, any case) to
	 * leave in the title as written, as their chips' × does. `date` is the day
	 * it's scheduled for when the text names none.
	 */
	quickAdd(text: string, keep: readonly string[] = [], date?: string): QuickAdd {
		const q = this.#readQuickAdd(text, keep);
		if (!date || q.deadline || q.parts.some((p) => p.kind === 'date' || p.kind === 'repeat'))
			return q;
		return {
			...q,
			scheduled: { ...(q.scheduled ?? { time: null, endTime: null }), date },
		};
	}

	#readQuickAdd(text: string, keep: readonly string[]): QuickAdd {
		const options = { today: localNow().date, keywords: this.vault.keywords };
		const first = parseQuickAdd(text, options);
		const kept = new Set(keep.map((k) => k.toLowerCase()));
		const at = first.parts.filter((p) => kept.has(p.text.toLowerCase())).map((p) => p.from);
		return at.length ? parseQuickAdd(text, { ...options, keep: at }) : first;
	}

	/**
	 * Capture with a template: expand it, then add it to today's daily note, a
	 * file under a heading (created if missing), or a new note. Null if
	 * nothing was saved (so what was typed must stay).
	 */
	captureWith(
		template: CaptureTemplate,
		input: {
			text: string;
			values?: Record<string, string>;
			title?: string;
			link?: string;
			/** A quick add's parts to keep as words. */
			keep?: readonly string[];
			/** The day a quick add is for, when its text names none. */
			date?: string | undefined;
		},
	): CaptureResult | null {
		const now = localNow();
		const quick =
			template.parse && template.type === 'entry'
				? this.quickAdd(input.text, input.keep, input.date)
				: null;
		const ctx = {
			now,
			text: quick ? quick.title : input.text.trim(),
			values: input.values,
			link: input.link,
		};
		const target = this.captureTarget(template.target);
		if (target.kind === 'node') {
			const body = shapeCapture(expandTemplate(template.template, ctx), template.type);
			const title = (input.title ?? '').replace(/\s+/g, ' ').trim() || body.split('\n')[0]!.trim();
			if (!title) return null;
			const id = crypto.randomUUID();
			const path = this.#newNotePath(title);
			const text = newNodeSource(title, id) + (body.trim() ? `\n${body}\n` : '');
			if (!this.#write(path, text, `Capture ${template.name}: ${title}`)) return null;
			return { path, id, label: title };
		}
		let path: string;
		if (target.kind === 'daily') {
			this.ensureDaily(now.date);
			path = this.dailyPath(now.date);
		} else {
			path =
				(template.target.kind === 'inbox' && this.inboxPath) ||
				nodePath(this.layout, target.path.replace(/^\/+/, ''));
			if (!this.vault.file(path)) {
				const name = path
					.split('/')
					.pop()!
					.replace(/\.org$/i, '');
				this.#write(path, `#+title: ${name}\n`, `Create ${path}`);
			}
		}
		const file = this.vault.file(path);
		if (!file) return null;
		const next = applyChanges(
			file.source,
			applyTemplate(
				file.source,
				template,
				ctx,
				target.heading,
				quick ? (entry) => applyQuickAdd(entry, quick, file.index.keywords) : undefined,
			),
		);
		if (next === file.source) return null;
		const label = target.kind === 'daily' ? "today's note" : (file.index.title ?? path);
		if (!this.#write(path, next, `Capture ${template.name} to ${label}`)) return null;
		return { path, id: this.vault.fileNode(path)?.id ?? null, label };
	}

	/** Tick or untick a list item; false if it couldn't be (its box must go back). */
	toggleCheckbox(path: string, offset: number): boolean {
		const file = this.vault.file(path);
		if (!file) return false;
		const result = toggleCheckbox(file.source, offset);
		if (result.steps.length === 0) return false;
		return this.#write(path, result.text, `Update checklist in ${this.#title(path)}`);
	}

	setTodo(path: string, offset: number, keyword: string | null) {
		const file = this.vault.file(path);
		if (!file) return;
		const result = changeTodoState(file.source, offset, keyword, {
			config: file.index.keywords,
			now: localNow(),
			log: this.logSettings,
		});
		if (result.steps.length === 0) return;
		const heading = file.index.headlines.find((h) => h.pos === offset)?.title ?? this.#title(path);
		// org-provide-todo-statistics: recount the parent's [n/m] / [%] cookie.
		const parent = parentHeading(result.text, offset, file.index.keywords);
		if (parent !== null)
			result.text = applyChanges(
				result.text,
				updateTodoCookies(result.text, parent, file.index.keywords),
			);
		// org-clock-out-when-done: finishing a clocked task stops its clock (a
		// repeating task too: the hook sees the done state before it repeats).
		const target = keyword ?? '';
		if (file.index.keywords.doneKeywords.includes(target))
			result.text = applyChanges(
				result.text,
				clockOut(result.text, offset, localNow(), file.index.keywords),
			);
		this.#write(
			path,
			result.text,
			`${result.repeated ? 'Repeat' : (result.keyword ?? 'Clear state')}: ${heading}`,
		);
	}

	/** Turn an unlinked mention into a link to the node: `[[id:ID][mention]]`. Undoable. */
	linkMention(path: string, offset: number, text: string, id: string) {
		this.linkMentions(path, [{ from: offset, to: offset + text.length, text, id }]);
	}

	/** Link several mentions in a file at once (one Undo). Ones that moved are skipped. */
	linkMentions(path: string, mentions: { from: number; to: number; text: string; id: string }[]) {
		const file = this.vault.file(path);
		if (!file) return;
		const ok = mentions.filter((m) => file.source.slice(m.from, m.to) === m.text);
		if (!ok.length) return;
		const label = ok.length === 1 ? `Linked “${ok[0]!.text}”` : `Linked ${ok.length} mentions`;
		this.#undoable(
			path,
			label,
			() => this.#write(path, applyChanges(file.source, linkMentionChanges(ok)), label),
			'link',
		);
	}

	// ------------------------------------------------------------------ link suggestions

	#matcher: { rev: number; key: string; matcher: Matcher; gen: number } | null = null;
	#mentionCache = new Map<string, { key: string; source: string; found: Mention[] }>();

	/** Every note's title and aliases, ready to find in text (rebuilt when they change). */
	get mentionMatcher(): Matcher {
		const rev = this.rev;
		if (this.#matcher?.rev === rev) return this.#matcher.matcher;
		const nodes = [...this.vault.nodes.values()];
		const key = nodes
			.map((n) => [n.id, n.file, n.level, n.title, ...n.aliases].join('\u0001'))
			.join('\u0000');
		this.#matcher =
			this.#matcher?.key === key
				? { ...this.#matcher, rev }
				: { rev, key, matcher: mentionMatcher(nodes), gen: (this.#matcher?.gen ?? 0) + 1 };
		return this.#matcher.matcher;
	}

	/**
	 * The Link to… picker: `words` being linked (shown, and the starting
	 * search); `pick` gets the chosen (or new) note, `cancel` runs if closed.
	 */
	linkPicker = $state<{
		query: string;
		words: string | null;
		pick: (id: string, title: string) => void;
		cancel?: () => void;
	} | null>(null);

	/** The menu for a link suggestion tapped in the reading view. */
	mentionMenu = $state<{ path: string; mention: Mention; anchor: HTMLElement } | null>(null);

	/** Notes never suggested as links, in this vault. */
	get mentionIgnore(): string[] {
		return this.activeVault?.mentionIgnore ?? [];
	}

	/**
	 * Other notes named in a file's text and not linked from it (link
	 * suggestions): in `range` if given (a heading note's subtree).
	 */
	mentionsIn(path: string, range?: [number, number]): Mention[] {
		const file = this.vault.file(path);
		if (!file) return [];
		const matcher = this.mentionMatcher;
		const ignore = this.mentionIgnore;
		// A new matcher (a title or alias changed) has a new generation.
		const key = [this.#matcher!.gen, ignore.join(','), this.mentionEvery].join('|');
		const slot = `${path}\u0000${range?.join('-') ?? ''}`;
		const hit = this.#mentionCache.get(slot);
		if (hit && hit.source === file.source && hit.key === key) return hit.found;
		const linked = new Set<string>();
		for (const link of file.index.links) {
			if (link.type === 'id') linked.add(link.dest);
			else {
				const id = this.vault.resolve({ type: link.type, dest: link.dest });
				if (id) linked.add(id);
			}
		}
		const found = findMentions(file.source, matcher, {
			path,
			linked,
			ignore: new Set(ignore),
			every: this.mentionEvery,
			...(range ? { range } : {}),
		});
		this.#mentionCache.set(slot, { key, source: file.source, found });
		return found;
	}

	/** Stop (or start again) suggesting links to a note in this vault. */
	async ignoreMention(id: string, ignore = true) {
		const now = new Set(this.mentionIgnore);
		if (ignore) now.add(id);
		else now.delete(id);
		await this.updateVault({ mentionIgnore: [...now] });
	}

	// ------------------------------------------------------------------ refile and archive

	/**
	 * The maths sheet: the formula being written (or edited), and what to do
	 * with it. The editor opens it and puts the result where the cursor was.
	 */
	mathSheet = $state<{
		tex: string;
		display: boolean;
		editing: boolean;
		apply: (tex: string, display: boolean) => void;
	} | null>(null);

	// ------------------------------------------------------------------ pictures

	/** The folder pictures added from the app go into. */
	get imageDir(): string {
		return this.activeVault?.imageDir ?? 'images';
	}

	/** The picture sheet: a chosen file, and where its link goes once saved. */
	imageSheet = $state<{
		file: File;
		note: string;
		insert: (link: string, caption: string) => void;
	} | null>(null);

	/**
	 * Save a picture into the vault's images folder and return its org link
	 * from `note`. Git vaults list it with the other changes; cloud vaults
	 * upload it straight away; folder vaults write it to disk.
	 */
	async saveImage(note: string, name: string, bytes: Uint8Array, ext: string): Promise<string> {
		const { imagePath, imageLink } = await import('$lib/vault/images');
		const path = imagePath(this.imageDir, name, ext, new Date());
		if (this.#demoReady) await this.#demoReady;
		const ws = this.#ws;
		if (!ws) throw new Error('This vault can’t store pictures here.');
		if (!this.#leading()) throw new Error('This vault is being edited in another tab.');
		await ws.writeBytes(path, bytes);
		this.#announce();
		this.rev += 1;
		this.#scheduleStatus();
		return imageLink(note, path);
	}

	// ------------------------------------------------------------------ tables

	/** The table editor sheet: the table at `offset` in `path`. */
	tableSheet = $state<{ path: string; offset: number; done?: () => void } | null>(null);

	/**
	 * Write a table back, aligned as org-table-align does, with its formulas
	 * (`#+TBLFM`). `before` is their text when editing began: if it has changed
	 * since (a sync, or Emacs), nothing is written and this returns false.
	 */
	replaceTable(
		path: string,
		offset: number,
		before: string,
		rows: TableRow[],
		formulas: string[],
	): boolean {
		const file = this.vault.file(path);
		const t = file && tableSource(file.source, offset);
		if (!file || !t || file.source.slice(t.from, t.to) !== before) return false;
		const changes = tableChanges(file.source, offset, rows, formulas);
		if (!changes.length) return true;
		return this.#write(
			path,
			applyChanges(file.source, changes),
			`Edit table in ${this.#title(path)}`,
		);
	}

	/** Open the refile picker for a heading. */
	refileSheet = $state<{ path: string; pos: number } | null>(null);

	/**
	 * Move a subtree (org-refile): the last child of `target.pos`, or a
	 * top-level tree at the end of `target.path` when `pos` is null. False if
	 * nothing was moved.
	 */
	refile(path: string, pos: number, target: { path: string; pos: number | null }): boolean {
		const from = this.vault.file(path);
		const to = this.vault.file(target.path);
		if (!from || !to) return false;
		const title = headlineAt(from.source, pos, from.index.keywords)?.title.value ?? 'heading';
		const where =
			target.pos === null
				? to.index.title || target.path
				: (headlineAt(to.source, target.pos, to.index.keywords)?.title.value ?? '');
		const message = `Refile ${title} → ${where}`;
		if (path === target.path) {
			const changes = refileWithin(from.source, pos, target.pos, from.index.keywords);
			return !!changes && this.#write(path, applyChanges(from.source, changes), message);
		}
		const r = refileAcross(
			from.source,
			pos,
			to.source,
			target.pos,
			from.index.keywords,
			to.index.keywords,
		);
		if (!r) return false;
		if (!this.#write(target.path, applyChanges(to.source, r.target), message)) return false;
		return this.#write(path, applyChanges(from.source, r.source), message);
	}

	/**
	 * Archive a subtree (org-archive-subtree) to its archive location: by
	 * default `<file>_archive` beside the file. Returns where it went, or an
	 * error message.
	 */
	archive(path: string, pos: number): Promise<{ to: string } | { error: string }> {
		const file = this.vault.file(path);
		if (!file) return Promise.resolve({ error: 'File not found' });
		const line = lineTextAt(file.source, pos);
		// One at a time: two at once would each add to the archive as it was before.
		const run = this.#archiving.then(() => this.#archive(path, pos, line));
		this.#archiving = run.catch(() => undefined);
		return run;
	}
	#archiving: Promise<unknown> = Promise.resolve();

	/** `line` is the heading's own line: how to tell it's still the one at `pos`. */
	async #archive(
		path: string,
		pos: number,
		line: string,
	): Promise<{ to: string } | { error: string }> {
		const ws = this.#ws;
		if (!ws) return { error: "The demo's storage isn't ready yet; try again in a moment." };
		if (!this.#leading()) return { error: 'Another tab is editing this vault.' };
		await this.flush();
		const locate = (source: string) =>
			archiveLocation(source, pos, path, this.#keywords(path)).file;
		const target = locate(this.vault.file(path)?.source ?? '');
		let stored: string | null = null;
		if (target && !this.vault.file(target)) {
			try {
				stored = await ws.readText(target);
			} catch {
				// It may be there: never write over it as if it were empty.
				return { error: `${target} can’t be read.` };
			}
		}
		// Notes may have changed (or another vault opened) while that was read:
		// work from what they say now.
		const file = this.vault.file(path);
		if (!file || this.#ws !== ws) return { error: 'File not found' };
		if (lineTextAt(file.source, pos) !== line) {
			const same = file.index.headlines.filter((h) => lineTextAt(file.source, h.pos) === line);
			if (same.length !== 1) return { error: 'The note has just changed; try again.' };
			pos = same[0]!.pos;
		}
		if (locate(file.source) !== target) return { error: 'The note has just changed; try again.' };
		const kw = file.index.keywords;
		const entry = file.index.headlines.find((h) => h.pos === pos);
		const h = headlineAt(file.source, pos, kw);
		const own = h?.tags?.values ?? [];
		const r = archiveSubtree(
			file.source,
			pos,
			path,
			{
				now: localNow(),
				file: path,
				category:
					entry?.category ??
					path
						.split('/')
						.pop()!
						.replace(/\.org$/i, ''),
				inheritedTags: (entry?.tags ?? []).filter((t) => !own.includes(t)),
			},
			target ? (this.vault.file(target)?.source ?? stored) : null,
			kw,
		);
		if (!r) return { error: 'Nothing to archive here' };
		const message = `Archive ${h?.title.value ?? 'heading'}`;
		if (r.archivePath && r.archiveText !== null) {
			const inVault = /\.org$/i.test(r.archivePath);
			if (!this.#write(r.archivePath, r.archiveText, message, { inVault, was: stored }))
				return { error: 'Another tab is editing this vault.' };
		}
		this.#write(path, applyChanges(file.source, r.source), message);
		return { to: r.archivePath ?? path };
	}

	// ------------------------------------------------------------------ clock

	/** Running clocks across the vault (normally one), newest first. */
	get runningClocks() {
		void this.rev;
		const out: {
			path: string;
			heading: number;
			title: string;
			start: { date: string; time: string };
		}[] = [];
		for (const file of this.vault.files.values())
			for (const c of runningClocks(file.source, file.index.keywords))
				out.push({ path: file.path, heading: c.heading, title: c.title, start: c.start });
		return out.sort((a, b) => clockMillis(b.start) - clockMillis(a.start));
	}

	/**
	 * Clock in on a heading. Like `org-clock-in`, a clock running elsewhere is
	 * clocked out first, at the same minute; one already running here goes on.
	 */
	clockIn(path: string, heading: number) {
		const now = localNow();
		for (const c of this.runningClocks) {
			if (c.path === path && c.heading === heading) return;
			const before = this.vault.file(c.path)?.source.length ?? 0;
			this.#edit(
				c.path,
				(src) => clockOut(src, c.heading, now, this.#keywords(c.path)),
				`Clock out: ${c.title}`,
			);
			// Closing a clock earlier in the same file moves this heading down.
			if (c.path === path && c.heading < heading)
				heading += (this.vault.file(path)?.source.length ?? before) - before;
		}
		const file = this.vault.file(path);
		if (!file) return;
		this.#edit(
			path,
			(src) =>
				clockIn(src, heading, now, {
					logDrawer: this.logSettings.logIntoDrawer,
					config: file.index.keywords,
				}),
			`Clock in: ${headlineAt(file.source, heading, file.index.keywords)?.title.value ?? this.#title(path)}`,
		);
	}

	clockOut(path: string, heading: number) {
		const minutes = this.#clockMinutes(path, heading);
		this.#undoable(
			path,
			minutes === null ? 'Clock stopped' : `Clock stopped · ${formatDuration(minutes)}`,
			() =>
				this.#edit(
					path,
					(src) => clockOut(src, heading, localNow(), this.#keywords(path)),
					'Clock out',
				),
		);
	}

	clockCancel(path: string, heading: number) {
		this.#undoable(path, 'Clock cancelled', () =>
			this.#edit(path, (src) => clockCancel(src, heading, this.#keywords(path)), 'Cancel clock'),
		);
	}

	/**
	 * The last change that can be undone for a few seconds (a clock stopped or
	 * cancelled, a task completed or deferred by a swipe), shown by the clock bar.
	 */
	clockUndo = $state<{
		path: string;
		before: string;
		after: string;
		text: string;
		icon?: UndoIcon;
		/** Only says something (an undo that couldn't be): there's nothing to undo. */
		note?: boolean;
	} | null>(null);

	/** Say something in the clock bar for a few seconds. */
	say(text: string) {
		this.clockUndo = { path: '', before: '', after: '', text, icon: 'alert', note: true };
	}

	#undoable(path: string, text: string, run: () => void, icon?: UndoIcon) {
		const before = this.vault.file(path)?.source;
		run();
		const after = this.vault.file(path)?.source;
		if (before !== undefined && after !== undefined && after !== before)
			this.clockUndo = { path, before, after, text, ...(icon ? { icon } : {}) };
	}

	#headingTitle(path: string, offset: number): string {
		const file = this.vault.file(path);
		return (
			(file && headlineAt(file.source, offset, file.index.keywords)?.title.value) ||
			this.#title(path)
		);
	}

	/** Mark a task done (its file's first done keyword), undoable for a few seconds. */
	completeTask(path: string, offset: number) {
		const done = this.vault.file(path)?.index.keywords.doneKeywords[0];
		if (!done) return;
		const title = this.#headingTitle(path, offset);
		this.#undoable(path, `Done: ${title}`, () => this.setTodo(path, offset, done), 'check');
	}

	/** Open a done task again (its file's first TODO keyword), undoable for a few seconds. */
	reopenTask(path: string, offset: number) {
		const todo = this.vault.file(path)?.index.keywords.todoKeywords[0];
		if (!todo) return;
		const title = this.#headingTitle(path, offset);
		this.#undoable(path, `Reopened: ${title}`, () => this.setTodo(path, offset, todo), 'undo');
	}

	/**
	 * Schedule a task for `date` (keeping its time and repeater), or remove its
	 * schedule, undoable for a few seconds. `label` names the day for the bar.
	 */
	scheduleTask(
		path: string,
		offset: number,
		date: string | null,
		label: string,
		kind: 'SCHEDULED' | 'DEADLINE' = 'SCHEDULED',
	) {
		const file = this.vault.file(path);
		if (!file) return;
		const time = getPlanning(file.source, offset, file.index.keywords)[kind]?.time;
		const title = this.#headingTitle(path, offset);
		this.#undoable(
			path,
			`${label}: ${title}`,
			() => this.setPlanningDate(path, offset, kind, date && time ? `${date}T${time}` : date),
			'calendar',
		);
	}

	/**
	 * Plan a heading on the day planner: its SCHEDULED (or DEADLINE) stamp
	 * gets `date` at `start`–`end` (minutes from midnight; repeater and warning
	 * stay), or with `start` null just the date (the time taken off).
	 * Undoable for a few seconds.
	 */
	planTask(
		path: string,
		offset: number,
		kind: 'SCHEDULED' | 'DEADLINE',
		date: string,
		start: number | null,
		end: number | null = null,
	) {
		const title = this.#headingTitle(path, offset);
		const hhmm = (n: number) => fromMinutes(n);
		const range = start === null ? null : `${hhmm(start)}${end !== null ? `-${hhmm(end)}` : ''}`;
		this.#undoable(
			path,
			range === null ? `No time: ${title}` : `${range.replace('-', '–')}: ${title}`,
			() => this.setPlanningDate(path, offset, kind, range === null ? date : `${date}T${range}`),
			'calendar',
		);
	}

	/** Set a task's TODO state, undoable for a few seconds. */
	setTodoUndoable(path: string, offset: number, keyword: string | null) {
		const title = this.#headingTitle(path, offset);
		this.#undoable(
			path,
			`${keyword ?? 'No state'}: ${title}`,
			() => this.setTodo(path, offset, keyword),
			'check',
		);
	}

	/** Add a task from the agenda: the capture sheet, on the template that reads quick adds. */
	addTask(date?: string) {
		const template = this.captureTemplates.find((t) => t.parse && t.type === 'entry');
		this.captureSheet = {
			...(template ? { templateId: template.id } : {}),
			...(date ? { date } : {}),
		};
	}

	/** What's written under a heading (not its dates, drawers or subheadings); null if it's gone. */
	entryText(path: string, pos: number): string | null {
		void this.rev;
		const file = this.vault.file(path);
		return (
			(file &&
				getEntryText(file.source, pos, file.index.keywords, this.logSettings.logIntoDrawer)) ??
			null
		);
	}

	/** Change what's written under a heading; false if it couldn't be. */
	setEntryText(path: string, pos: number, text: string): boolean {
		const kw = this.vault.file(path)?.index.keywords;
		return this.#edit(
			path,
			(s) => setEntryText(s, pos, text, kw, this.logSettings.logIntoDrawer),
			`Edit “${this.#headingTitle(path, pos)}”`,
		);
	}

	/** Set or clear a task's priority, undoable for a few seconds. */
	setPriorityUndoable(path: string, offset: number, priority: string | null) {
		const title = this.#headingTitle(path, offset);
		this.#undoable(
			path,
			`${priority ? `Priority ${priority}` : 'No priority'}: ${title}`,
			() => this.setPriority(path, offset, priority),
			'flag',
		);
	}

	/** Write text whose headings have changed places; what follows their places follows them. */
	#rearrange(path: string, moved: Moved | null, text: string, message: string, icon: UndoIcon) {
		const before = this.vault.file(path)?.source;
		if (!moved || before === undefined) return false;
		this.#undoable(path, text, () => this.#edit(path, () => moved.changes, message), icon);
		if (this.vault.file(path)?.source === before) return false;
		folds.move(path, moved.at);
		const sheet = this.headingSheet;
		if (sheet?.path === path) this.headingSheet = { path, pos: moved.at(sheet.pos) };
		return true;
	}

	/**
	 * Put a heading, with everything under it, where another starts (or one
	 * ends) and at that level, undoable for a few seconds. Where it is now, or
	 * `null` if it hasn't moved.
	 */
	placeHeading(path: string, offset: number, at: number, level: number): number | null {
		// Notes being typed belong to the heading at its old place.
		saveDrafts();
		const file = this.vault.file(path);
		if (!file) return null;
		const title = this.#headingTitle(path, offset);
		const moved = placeSubtree(file.source, offset, at, level, file.index.keywords);
		const icon = at < offset ? 'moveUp' : at > offset ? 'moveDown' : 'list';
		return this.#rearrange(path, moved, `Moved: ${title}`, `Move ${title}`, icon)
			? moved!.at(offset)
			: null;
	}

	/** Sort the headings under one (`null`: the file's top ones), as org-sort does. */
	sortHeadings(path: string, parent: number | null, key: SortKey, reverse = false): boolean {
		saveDrafts();
		const file = this.vault.file(path);
		if (!file) return false;
		const { date, time } = localNow();
		const moved = sortSubtrees(file.source, parent, key, {
			reverse,
			config: file.index.keywords,
			now: `${date}T${time}`,
		});
		const what = parent === null ? this.#title(path) : this.#headingTitle(path, parent);
		return this.#rearrange(path, moved, `Sorted: ${what}`, `Sort ${what}`, 'list');
	}

	/** Delete a heading and everything under it, undoable for a few seconds. */
	deleteHeading(path: string, offset: number) {
		const title = this.#headingTitle(path, offset);
		const file = this.vault.file(path);
		const kw = file?.index.keywords;
		// What goes with it, said: it may not show where it was deleted from.
		const heads = file?.index.headlines ?? [];
		const at = heads.findIndex((h) => h.pos === offset);
		const next = heads.findIndex((h, i) => i > at && h.level <= heads[at]!.level);
		const inside = at === -1 ? 0 : (next === -1 ? heads.length : next) - at - 1;
		const too = inside
			? ` (and ${inside === 1 ? 'a heading' : `${inside} headings`} under it)`
			: '';
		this.#undoable(
			path,
			`Deleted: ${title}${too}`,
			() => this.#edit(path, (src) => deleteSubtree(src, offset, kw), `Delete ${title}`),
			'trash',
		);
	}

	get #inboxFile(): string {
		return (this.activeVault?.inbox || 'inbox.org').replace(/^\/+/, '');
	}

	/** The heading in the inbox file that's the inbox, or `null` for the whole file. */
	get inboxHeading(): string | null {
		return this.activeVault?.inboxHeading?.trim() || null;
	}

	/** Whether the inbox's heading (if it's one) is in its file yet: the first capture adds it. */
	get inboxHeadingFound(): boolean {
		const file = this.inboxPath ? this.vault.file(this.inboxPath) : null;
		return !this.inboxHeading || !!(file && under(file.index.headlines, this.inboxHeading));
	}

	/**
	 * Make a file, or one heading in it, the inbox. Capture templates that
	 * filed into the inbox by its name go on filing into it.
	 */
	async setInbox(path: string, heading: string | null) {
		const [was, wasUnder] = [this.#inboxFile, this.inboxHeading];
		const same = (p: string) => p === was || nodePath(this.layout, p) === this.inboxPath;
		const templates = this.activeVault?.captureTemplates;
		const follow = templates?.map((t) =>
			t.target.kind === 'file' && same(t.target.path) && (t.target.heading || null) === wasUnder
				? { ...t, target: { kind: 'inbox' as const } }
				: t,
		);
		// Typed in another case, it's still the heading there is.
		const file = path.trim().replace(/^\/+/, '') || 'inbox.org';
		const there = this.vault.file(file) ?? this.vault.file(nodePath(this.layout, file));
		const name = heading?.trim() ?? '';
		const titles = there?.index.headlines.map((h) => h.title) ?? [];
		const known = titles.includes(name)
			? name
			: titles.find((t) => t.toLowerCase() === name.toLowerCase());
		await this.updateVault({
			inbox: file,
			inboxHeading: known ?? name,
			...(follow ? { captureTemplates: $state.snapshot(follow) as CaptureTemplate[] } : {}),
		});
	}

	/** Where a template writes: the inbox is a file, and maybe a heading in it. */
	captureTarget(target: CaptureTarget): Exclude<CaptureTarget, { kind: 'inbox' }> {
		return target.kind === 'inbox'
			? { kind: 'file', path: this.#inboxFile, heading: this.inboxHeading }
			: target;
	}

	/** The inbox file (Settings → Tasks, `inbox.org` by default), when it exists. */
	get inboxPath(): string | null {
		void this.rev;
		const want = this.#inboxFile;
		for (const p of [want, nodePath(this.layout, want)]) if (this.vault.file(p)) return p;
		return null;
	}

	/** What's in the inbox: its open items (see inbox.ts), in file order. */
	get inbox(): InboxItem[] {
		const path = this.inboxPath;
		const file = path ? this.vault.file(path) : null;
		if (!path || !file) return [];
		const heads = file.index.headlines;
		const items = this.inboxHeading ? (under(heads, this.inboxHeading) ?? []) : heads;
		return inboxEntries(items, file.index.keywords.doneKeywords).map((h) => {
			const next = heads.find((o) => o.pos > h.pos)?.pos ?? file.source.length;
			// The file may end on the heading's own line, with nothing under it.
			const eol = file.source.indexOf('\n', h.pos);
			const body = file.source
				.slice(eol === -1 ? next : eol + 1, next)
				.split('\n')
				.filter((l) => !/^\s*(?:(?:SCHEDULED|DEADLINE|CLOSED):|:[\w-]+:\s*$|:END:)/i.test(l))
				.join('\n')
				.trim();
			return { ...h, path, excerpt: body.length > 280 ? `${body.slice(0, 280)}…` : body };
		});
	}

	/** Keywords that mean "waiting" (Settings → Tasks, or ones named like WAIT). */
	get waitKeywords(): string[] {
		return (
			this.activeVault?.waitKeywords ??
			this.vault.keywords.todoKeywords.filter((k) => WAITING.test(k))
		);
	}

	get lastReview(): string | null {
		return this.activeVault?.lastReview ?? null;
	}

	/** A finished weekly review: remember the day. */
	async finishReview() {
		await this.updateVault({ lastReview: localNow().date });
	}

	/** Effort units (org-duration-units) for this vault: org's, or a working day. */
	get effortUnits(): DurationUnits {
		return durationUnits(
			this.activeVault?.effortDayHours ?? 24,
			this.activeVault?.effortWeekDays ?? 7,
		);
	}

	/** A heading's Effort in minutes, read with this vault's units. */
	effortOf(item: { file: string; pos: number; effort?: number | null }): number | null {
		const file = this.vault.file(item.file);
		const raw = file ? getProperty(file.source, item.pos, 'Effort', file.index.keywords) : null;
		return raw === null ? (item.effort ?? null) : durationToMinutes(raw, this.effortUnits);
	}

	/**
	 * Add work sessions (time blocks) to a task, as timestamps in its entry; a
	 * task with no date yet is SCHEDULED for the first one's day. Undoable.
	 */
	addSessions(
		path: string,
		offset: number,
		sessions: readonly { date: string; start: number; end: number }[],
		label?: string,
	) {
		if (!sessions.length) return;
		const file = this.vault.file(path);
		if (!file) return;
		const kw = file.index.keywords;
		const title = this.#headingTitle(path, offset);
		const stamp = (s: { date: string; start: number; end: number }) =>
			makeTimestamp({
				date: s.date,
				time: fromMinutes(s.start),
				endTime: fromMinutes(s.end),
				active: true,
			});
		this.#undoable(
			path,
			label ?? `${fromMinutes(sessions[0]!.start)}–${fromMinutes(sessions[0]!.end)}: ${title}`,
			() =>
				this.#edit(
					path,
					(src) => {
						let next = src;
						if (!getPlanning(next, offset, kw).SCHEDULED)
							next = applyChanges(
								next,
								setPlanning(
									next,
									offset,
									'SCHEDULED',
									makeTimestamp({ date: sessions[0]!.date, active: true }),
									kw,
								),
							);
						for (const s of sessions)
							next = applyChanges(next, addSession(next, offset, stamp(s), kw));
						return [{ from: 0, to: src.length, insert: next }];
					},
					`Plan ${title}`,
				),
			'calendar',
		);
	}

	/** Move or resize a session (by where its timestamp is). Undoable. */
	moveSession(
		path: string,
		offset: number,
		session: { from: number; to: number },
		next: { date: string; start: number; end: number },
	) {
		const title = this.#headingTitle(path, offset);
		const ts = makeTimestamp({
			date: next.date,
			time: fromMinutes(next.start),
			endTime: fromMinutes(next.end),
			active: true,
		});
		this.#undoable(
			path,
			`${fromMinutes(next.start)}–${fromMinutes(next.end)}: ${title}`,
			() => this.#edit(path, () => setSession(session, ts), `Move a session of ${title}`),
			'calendar',
		);
	}

	/** Remove a session. Undoable. */
	removeSessionAt(path: string, offset: number, session: { from: number; to: number }) {
		const title = this.#headingTitle(path, offset);
		this.#undoable(
			path,
			`Session removed: ${title}`,
			() => this.#edit(path, (src) => removeSession(src, session), `Remove a session of ${title}`),
			'calendar',
		);
	}

	get workHours(): { start: string; end: string } {
		return this.activeVault?.workHours ?? DEFAULT_WORK_HOURS;
	}

	/** Put back the last undoable change, or say why not (the file has changed since). */
	undoClock() {
		const u = this.clockUndo;
		if (!u || u.note) return;
		if (this.vault.file(u.path)?.source !== u.after)
			return this.say(`Can’t undo: ${this.#title(u.path)} has changed since`);
		if (this.#write(u.path, u.before, `Undo “${u.text}”`)) this.clockUndo = null;
	}

	#clockMinutes(path: string, heading: number): number | null {
		const c = this.runningClocks.find((r) => r.path === path && r.heading === heading);
		return c ? Math.max(0, Math.floor((Date.now() - clockMillis(c.start)) / 60_000)) : null;
	}

	/** Minutes clocked in a heading's subtree, and its Effort, for display. */
	clockSummary(path: string, heading: number): { minutes: number; effort: number | null } {
		void this.rev;
		const file = this.vault.file(path);
		if (!file) return { minutes: 0, effort: null };
		const minutes = subtreeClockSum(file.source, heading, file.index.keywords);
		const effort = file.index.headlines.find((h) => h.pos === heading)?.effort ?? null;
		return { minutes, effort };
	}

	#keywords(path: string) {
		return this.vault.file(path)?.index.keywords ?? this.vault.keywords;
	}

	/** A heading's current state, read from its file (for the heading sheet). */
	heading(path: string, pos: number) {
		void this.rev;
		const file = this.vault.file(path);
		if (!file) return null;
		const kw = file.index.keywords;
		const h = headlineAt(file.source, pos, kw);
		if (!h || h.line.from !== pos) return null;
		const planning = getPlanning(file.source, pos, kw);
		const entry = file.index.headlines.find((e) => e.pos === pos);
		return {
			level: h.level,
			todo: h.keyword?.value ?? null,
			priority: h.priority?.value ?? null,
			title: h.title.value,
			tags: h.tags?.values ?? [],
			scheduled: planning.SCHEDULED,
			deadline: planning.DEADLINE,
			id: getProperty(file.source, pos, 'ID', kw),
			ownerId: entry?.ownerId ?? null,
			keywords: kw,
		};
	}

	setTitle(path: string, offset: number, title: string): boolean {
		const kw = this.vault.file(path)?.index.keywords;
		return this.#edit(
			path,
			(s) => setHeadlineTitle(s, offset, title, kw),
			`Retitle heading in ${this.#title(path)}`,
		);
	}

	/**
	 * Open a heading in the source editor at its line, in whichever file it
	 * is (a note, or a file without an ID such as the inbox): where to go
	 * (to read it, if another tab is editing the vault).
	 */
	editHeading(path: string, pos: number): string {
		const owner = this.vault.file(path)?.index.headlines.find((h) => h.pos === pos)?.ownerId;
		if (this.mayEdit()) {
			this.editAt = pos;
			this.editing = true;
		}
		return owner ? href.node(owner) : href.file(path);
	}

	/** A heading's line in its file (1-based), as an org `::42` search. */
	lineOf(path: string, pos: number): string | null {
		const source = this.vault.file(path)?.source;
		if (!source) return null;
		let line = 1;
		for (let i = source.indexOf('\n'); i !== -1 && i < pos; i = source.indexOf('\n', i + 1))
			line += 1;
		return String(line);
	}

	/** Where to read a heading: its own note, or its note or file scrolled to it. */
	headingHref(path: string, pos: number): string {
		const h = this.vault.file(path)?.index.headlines.find((x) => x.pos === pos);
		const own = h ? this.vault.nodes.get(h.ownerId ?? '') : undefined;
		if (own && own.pos === pos && own.level > 0) return href.node(own.id);
		const line = this.lineOf(path, pos);
		return h?.ownerId ? href.node(h.ownerId, line) : href.file(path, line);
	}

	setPriority(path: string, offset: number, priority: string | null) {
		const kw = this.vault.file(path)?.index.keywords;
		this.#edit(
			path,
			(s) => setPriority(s, offset, priority, kw),
			`Set priority in ${this.#title(path)}`,
		);
	}

	setTags(path: string, offset: number, tags: string[]): boolean {
		const kw = this.vault.file(path)?.index.keywords;
		return this.#edit(
			path,
			(s) => setHeadlineTags(s, offset, tags, kw),
			`Tag ${this.#title(path)}`,
		);
	}

	/** Set a note's own tags: a heading's, or the file's `#+filetags:`. */
	setNoteTags(id: string, tags: string[]): boolean {
		const node = this.vault.node(id);
		if (!node) return false;
		if (node.level > 0) return this.setTags(node.file, node.pos, tags);
		return this.#edit(node.file, (s) => setFiletags(s, tags), `Tag ${node.title}`);
	}

	/**
	 * Set or clear a SCHEDULED/DEADLINE date (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`),
	 * keeping repeaters and, unless the input has an end time of its own, how
	 * long it lasts (`10:00-11:30`).
	 */
	setPlanningDate(path: string, offset: number, kind: PlanningKind, input: string | null): boolean {
		const kw = this.vault.file(path)?.index.keywords;
		return this.#edit(
			path,
			(s) => {
				if (!input) return setPlanning(s, offset, kind, null, kw);
				const base = getPlanning(s, offset, kw)[kind];
				const ts = parseTimestampInput(input, base, { active: kind !== 'CLOSED' });
				return ts ? setPlanning(s, offset, kind, keepLength(ts, base), kw) : [];
			},
			`${input ? 'Set' : 'Clear'} ${kind.toLowerCase()} in ${this.#title(path)}`,
		);
	}

	/**
	 * Set or take off a heading's repeater (`+1w`, `.+2d`…). It goes on
	 * SCHEDULED, or on DEADLINE when that's the only date; with neither, a
	 * repeat starts today.
	 */
	setRepeater(path: string, offset: number, repeater: string | null) {
		const kw = this.vault.file(path)?.index.keywords;
		this.#edit(
			path,
			(s) => {
				const planning = getPlanning(s, offset, kw);
				const kind: PlanningKind =
					!planning.SCHEDULED && planning.DEADLINE ? 'DEADLINE' : 'SCHEDULED';
				const ts = planning[kind];
				if (!ts) {
					if (!repeater) return [];
					const start = makeTimestamp({ date: localNow().date, repeater, active: true });
					return setPlanning(s, offset, kind, start, kw);
				}
				if (ts.repeater === repeater) return [];
				return setPlanning(s, offset, kind, withTimestamp(ts, { repeater }), kw);
			},
			`${repeater ? 'Repeat' : 'Stop repeating'} ${this.#title(path)}`,
		);
	}

	/** Give a heading an `:ID:` so org-roam treats it as a node. Returns the id. */
	makeNode(path: string, offset: number): string | null {
		const file = this.vault.file(path);
		if (!file) return null;
		const existing = getProperty(file.source, offset, 'ID', file.index.keywords);
		if (existing) return existing;
		const id = crypto.randomUUID();
		const made = this.#edit(
			path,
			(s) => setProperty(s, offset, 'ID', id, file.index.keywords),
			`Make a node in ${this.#title(path)}`,
		);
		return made ? id : null;
	}

	/** Give a whole file an `:ID:` (a drawer at the top, as org-roam writes it), making it a note. */
	makeFileNode(path: string): string | null {
		const file = this.vault.file(path);
		if (!file) return null;
		const existing = getProperty(file.source, null, 'ID', file.index.keywords);
		if (existing) return existing;
		const id = crypto.randomUUID();
		const made = this.#edit(
			path,
			(s) => setProperty(s, null, 'ID', id, file.index.keywords),
			`Make ${this.#title(path)} a note`,
		);
		return made ? id : null;
	}

	/** A note's aliases or refs (`ROAM_ALIASES`, `ROAM_REFS`) as written. */
	roamValues(id: string, key: 'ROAM_ALIASES' | 'ROAM_REFS'): string[] {
		const node = this.vault.node(id);
		const file = node && this.vault.file(node.file);
		if (!node || !file) return [];
		const owner = node.level === 0 ? null : node.pos;
		return splitPropertyValues(getProperty(file.source, owner, key, file.index.keywords));
	}

	/** Replace a note's aliases or refs (org-roam-alias-add/-remove, -ref-add/-remove). */
	setRoamValues(id: string, key: 'ROAM_ALIASES' | 'ROAM_REFS', values: string[]): boolean {
		const node = this.vault.node(id);
		const file = node && this.vault.file(node.file);
		if (!node || !file) return false;
		const owner = node.level === 0 ? null : node.pos;
		const clean = [...new Set(values.map((v) => v.replace(/\s+/g, ' ').trim()).filter(Boolean))];
		return this.#edit(
			node.file,
			(s) =>
				setProperty(
					s,
					owner,
					key,
					clean.length ? joinPropertyValues(clean) : null,
					file.index.keywords,
				),
			`${key === 'ROAM_ALIASES' ? 'Aliases' : 'Refs'} for ${node.title}`,
		);
	}

	/** Set (or with `null` remove) a property of a heading, or of the file (`owner` null). */
	/** Is the heading a habit (`:STYLE: habit`)? */
	isHabitAt(path: string, pos: number): boolean {
		const file = this.vault.file(path);
		return !!file && isHabit(file.source, pos, file.index.keywords);
	}

	/**
	 * Turn a task into a habit (STYLE habit, and a repeating schedule: from
	 * today, every day, unless it has one), or stop it being one. Undoable.
	 */
	setHabit(path: string, pos: number, on: boolean) {
		const file = this.vault.file(path);
		if (!file) return;
		const kw = file.index.keywords;
		const next = on
			? makeHabit(file.source, pos, localNow().date, kw)
			: unmakeHabit(file.source, pos, kw);
		if (next === file.source) return;
		const title = this.#headingTitle(path, pos);
		const label = on ? `Now a habit: ${title}` : `No longer a habit: ${title}`;
		this.#undoable(path, label, () => this.#write(path, next, label), 'check');
	}

	/** A heading's Effort as written (`1:30`, `2d`), or ''. */
	effortText(path: string, pos: number): string {
		const file = this.vault.file(path);
		return file ? (getProperty(file.source, pos, 'Effort', file.index.keywords) ?? '').trim() : '';
	}

	/**
	 * Set a heading's Effort from what was typed (`1:30`, `45m`, `2h`, `2d`), or
	 * take it off with ''. Undoable. `false` if it isn't a duration.
	 */
	setEffort(path: string, pos: number, input: string): boolean {
		const value = effortValue(input, this.effortUnits);
		if (value === undefined) return false;
		if (value === (this.effortText(path, pos) || null)) return true;
		const title = this.#headingTitle(path, pos);
		this.#undoable(
			path,
			value === null ? `No estimate: ${title}` : `Effort ${value}: ${title}`,
			() => this.setPropertyValue(path, pos, 'Effort', value),
			'clock',
		);
		return true;
	}

	setPropertyValue(path: string, owner: number | null, key: string, value: string | null): boolean {
		const kw = this.vault.file(path)?.index.keywords;
		return this.#edit(
			path,
			(s) => setProperty(s, owner, key, value, kw),
			`${value === null ? 'Remove' : 'Set'} ${key} in ${this.#title(path)}`,
		);
	}

	/** Links elsewhere whose description is a note's title (what a rename would update). */
	linksNamed(id: string, title: string): { path: string; count: number }[] {
		const out: { path: string; count: number }[] = [];
		for (const file of this.vault.files.values()) {
			if (!file.source.includes(`id:${id}`)) continue;
			const count = renameLinkDescriptions(file.source, id, title, `${title}\u0000`).length;
			if (count) out.push({ path: file.path, count });
		}
		return out;
	}

	/** Rename a note; optionally update links that were described by its old title. */
	renameNode(id: string, title: string, updateLinks: boolean): boolean {
		const node = this.vault.node(id);
		const clean = title.replace(/\s+/g, ' ').trim();
		if (!node || !clean || clean === node.title) return false;
		const old = node.title;
		const kw = this.vault.file(node.file)?.index.keywords;
		const renamed = this.#edit(
			node.file,
			(s) => (node.level === 0 ? setFileTitle(s, clean) : setHeadlineTitle(s, node.pos, clean, kw)),
			`Rename ${old} to ${clean}`,
		);
		if (!renamed || !updateLinks) return renamed;
		for (const { path } of this.linksNamed(id, old))
			this.#edit(
				path,
				(s) => renameLinkDescriptions(s, id, old, clean),
				`Update links to ${clean}`,
			);
		return true;
	}

	/**
	 * Extract the heading at `pos` into a note of its own (org-roam-extract-subtree),
	 * linking to it from where it was. Returns the new note's id.
	 */
	extractNode(path: string, pos: number, leaveLink = true): string | null {
		const file = this.vault.file(path);
		if (!file) return null;
		const r = extractSubtree(file.source, pos, crypto.randomUUID(), {
			leaveLink,
			config: file.index.keywords,
		});
		if (!r) return null;
		// The new note first, so the link left behind never points nowhere.
		if (!this.#write(this.#newNotePath(r.title), r.text, `Extract ${r.title} into its own note`))
			return null;
		this.#edit(path, () => r.changes, `Extract ${r.title} from ${this.#title(path)}`);
		return r.id;
	}

	#title(path: string) {
		return this.vault.file(path)?.index.title ?? path;
	}

	/** Is this a file that can only be shown? Then say so (see `NotUtf8`). */
	#notUtf8(path: string): boolean {
		if (!this.#ws?.unreadable.has(path)) return false;
		this.sync = { kind: 'error', message: new NotUtf8(path).message };
		return true;
	}

	// ------------------------------------------------------------------ git

	#scheduleStatus() {
		if (this.#statusTimer) clearTimeout(this.#statusTimer);
		this.#statusTimer = setTimeout(() => void this.refreshGit(), 250);
	}

	/** Re-read branch, uncommitted changes and ahead/behind (no network). */
	async refreshGit() {
		const ws = this.workspace;
		if (!ws) {
			this.unsettled = [];
			this.git = { branch: '', changes: [], ahead: 0, behind: 0, hasRemote: false };
			return;
		}
		const [changes, counts, branch] = await Promise.all([
			ws.status(),
			ws.aheadBehind(),
			ws.repo.branch(),
		]);
		// Pulled in another tab, or another branch now: those conflicts are no more.
		if (!counts.behind || branch !== this.git.branch) this.unsettled = [];
		this.git = { branch, changes, ...counts, hasRemote: ws.repo.hasRemote() };
	}

	async commit(paths: string[], message: string): Promise<boolean> {
		const ws = this.workspace;
		if (!ws || !message.trim() || paths.length === 0 || !this.#leading()) return false;
		await this.flush();
		await ws.commit(paths, message.trim());
		this.#announce();
		await this.refreshGit();
		this.sync = {
			kind: 'done',
			message: `Committed ${paths.length} ${paths.length === 1 ? 'file' : 'files'}`,
		};
		return true;
	}

	async discard(path: string) {
		const ws = this.workspace;
		if (!ws || !this.#leading()) return;
		await this.flush();
		const source = await ws.discard(path);
		// Only notes are indexed: not archives, pictures, or org files elsewhere.
		if (inVault(this.layout, path)) {
			const [file] = this.#takeIn([{ path, source }]);
			await ws.cache([{ path, source, ...(file ? { file } : {}) }]);
		} else {
			this.#unsaved.forget(path);
			this.#dropUrls(path);
			this.rev += 1;
		}
		this.#announce();
		await this.refreshGit();
	}

	/**
	 * Revert one block (hunk) of a changed file to its committed text, the
	 * rest of the file's changes kept. Undoable, like any edit.
	 */
	async revertHunk(path: string, hunk: number, block?: number) {
		const ws = this.workspace;
		if (!ws || !this.#leading()) return;
		await this.flush();
		const { before, after } = await ws.diff(path);
		if (before === null || after === null) return;
		const { revertHunk } = await import('$lib/git/diff');
		const next = revertHunk(before, after, hunk, 3, block);
		if (next === after) return;
		const label = `Reverted a change in ${this.#title(path)}`;
		const inVault = !!this.vault.file(path);
		if (inVault) this.#undoable(path, label, () => this.#write(path, next, label), 'undo');
		else this.#write(path, next, label, { inVault: false });
	}

	async #run<T>(phase: string, task: (ws: Workspace) => Promise<T>): Promise<T | undefined> {
		const ws = this.workspace;
		if (!ws || this.sync.kind === 'busy' || !this.#leading()) return undefined;
		this.sync = { kind: 'busy', phase };
		try {
			await this.flush();
			await this.#freshCredentials(ws);
			return await task(ws);
		} catch (e) {
			const readOnly =
				!ws.record.credentials && (e as { code?: string }).code === 'UserCanceledError';
			this.sync = {
				kind: 'error',
				message: readOnly
					? 'This vault is read-only: your commits stay here. Add an access token in Settings to push them.'
					: describeGitError(e),
			};
			return undefined;
		} finally {
			if (this.sync.kind === 'busy') this.sync = { kind: 'idle' };
			this.#announce();
			await this.refreshGit().catch(() => undefined);
			this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
		}
	}

	/** Renew a signed-in vault's access token shortly before it expires. */
	async #freshCredentials(ws: Workspace) {
		const provider = ws.record.provider;
		const { needsRefresh, refreshCredentials, SignInUnreachable } = await import('$lib/auth/oauth');
		if (provider === 'other' || !needsRefresh(ws.record.credentials)) return;
		const { OAUTH_CONFIG, OAUTH_REDIRECT } = await import('./config');
		const { db } = await import('$lib/store/db');
		try {
			// Vaults opened from one sign-in share its refresh token, which may work only
			// once (GitHub): renew it once, for all of them.
			await exclusive('sign-in', async () => {
				const creds = (await db().vaults.get(ws.record.id))?.credentials ?? ws.record.credentials!;
				const old = creds.oauth?.refreshToken;
				const next = needsRefresh(creds)
					? await refreshCredentials(provider, creds, OAUTH_CONFIG, OAUTH_REDIRECT())
					: creds;
				ws.record.credentials = next;
				if (next === creds) return;
				const shares = (v: VaultRecord) =>
					v.provider === provider && !!old && v.credentials?.oauth?.refreshToken === old;
				await db().vaults.filter(shares).modify({ credentials: next });
				this.vaults = this.vaults.map((v) => (shares(v) ? { ...v, credentials: next } : v));
			});
		} catch (e) {
			if (e instanceof SignInUnreachable) throw e;
			throw new Error('Your sign-in has expired. Sign in again from Vaults to keep syncing.');
		}
	}

	/** Fetch, then fast-forward or merge. Conflicts open the resolver; uncommitted files are never overwritten. */
	async pull(resolutions?: Map<string, Resolution>) {
		if (this.cloud) return this.syncCloud({ resolutions });
		await this.#run('Pulling', async (ws) => {
			const before = this.#texts();
			const head = await ws.repo.head().catch(() => null);
			const result = await ws
				.pull(resolutions, (p) => (this.sync = { kind: 'busy', phase: p.phase }))
				.catch(async (e) => {
					// Failed, but after the new commits were in: show what's there now.
					if ((await ws.repo.head().catch(() => null)) !== head) await this.#readAgain(ws, before);
					throw e;
				});
			this.unsettled = result.status === 'conflict' ? result.conflicts : [];
			switch (result.status) {
				case 'conflict':
					this.sync = { kind: 'conflict', conflicts: result.conflicts };
					return;
				case 'blocked':
					this.sync = {
						kind: 'error',
						message: `${result.paths.map((p) => this.#title(p)).join(', ')} also changed on origin. Commit your edits (or discard them), and the two are put together.`,
						review: true,
					};
					return;
				case 'unsupported-conflict':
					this.sync = {
						kind: 'error',
						message: `A file on one side is a folder on the other: ${result.paths.join(', ')}. Merge that with another git client.`,
					};
					return;
				case 'no-remote':
					this.sync = { kind: 'done', message: 'This vault has no remote' };
					return;
				case 'pulled':
				case 'merged': {
					const n = result.paths.length;
					const done: SyncState = {
						kind: 'done',
						message:
							result.status === 'merged'
								? `Merged ${n} ${n === 1 ? 'file' : 'files'} — push when ready`
								: `Pulled ${n} ${n === 1 ? 'file' : 'files'}`,
					};
					if (result.moved) await this.#readAgain(ws, before);
					this.sync = done;
					if (result.moved) return;
					for (const p of result.paths) if (!inVault(this.layout, p)) this.#dropUrls(p);
					const text = (path: string) => this.vault.file(path)?.source ?? null;
					const was = (path: string) => before.get(path) ?? null;
					const typed = result.changes.filter(
						({ path, source }) => text(path) !== was(path) && text(path) !== source,
					);
					const files = this.#takeIn(result.changes.filter((c) => !typed.includes(c)));
					for (const { path, source } of typed) {
						// Edited here while files were being replaced: that edit is saved over
						// what came in, so put the two together.
						const now = text(path);
						if (now === null || source === null) continue;
						const merged = mergeText(was(path) ?? '', now, source);
						this.#write(path, merged.text, 'Merge with pulled changes');
						if (!merged.clean)
							this.sync = {
								kind: 'error',
								message: `You were editing ${path} where a pulled commit changed it. Your text is kept, uncommitted; see Changes for what differs.`,
							};
					}
					await ws.cache(
						result.changes
							.filter((c) => !typed.includes(c))
							.map((c) => {
								const file = files.find((f) => f.path === c.path);
								return { ...c, ...(file ? { file } : {}) };
							}),
					);
					return;
				}
				default:
					this.sync = { kind: 'done', message: 'Already up to date' };
			}
		});
	}

	async push() {
		await this.#run('Pushing', async (ws) => {
			const result = await ws.push((p) => (this.sync = { kind: 'busy', phase: p.phase }));
			this.sync = {
				kind: 'done',
				message:
					result.status === 'pushed'
						? `Pushed ${result.commits} ${result.commits === 1 ? 'commit' : 'commits'}`
						: result.status === 'no-remote'
							? 'This vault has no remote'
							: 'Nothing to push',
			};
		});
	}

	/** Pull, then push the commits made here. If pulling needs someone first, it stops there. */
	async syncRemote(resolutions?: Map<string, Resolution>) {
		this.#thenPush = true;
		await this.pull(resolutions);
		if (this.sync.kind !== 'done' || !this.git.ahead) return;
		const pulled = this.sync.message;
		await this.push();
		if (this.sync.kind === 'done' && /^(Pulled|Merged)/.test(pulled))
			this.sync = {
				kind: 'done',
				message: `${pulled.replace(/ — .*/, '')} · ${this.sync.message}`,
			};
	}

	/** Pull, and nothing after it. */
	pullOnly() {
		this.#thenPush = false;
		return this.pull();
	}

	/** Go on with the pull (or sync) that stopped at conflicts, with what was chosen. */
	async settleConflicts(resolutions: Map<string, Resolution>) {
		if (!this.cloud && this.#thenPush) await this.syncRemote(resolutions);
		else await this.pull(resolutions);
	}

	/** Back to conflicts left for later. */
	reviewConflicts() {
		if (this.cloud) void this.syncCloud();
		else if (this.unsettled.length && this.sync.kind !== 'busy')
			this.sync = { kind: 'conflict', conflicts: this.unsettled };
	}

	async fetchRemote() {
		await this.#run('Fetching', async (ws) => {
			const { behind } = await ws.fetch();
			this.sync = {
				kind: 'done',
				message: behind
					? `${behind} new ${behind === 1 ? 'commit' : 'commits'} to pull`
					: 'Already up to date',
			};
		});
	}

	async switchBranch(name: string) {
		const ws = this.workspace;
		if (!ws) return;
		await this.#run(`Switching to ${name}`, async () => {
			const before = this.#texts();
			const from = await ws.repo.branch();
			await ws.switchBranch(name);
			try {
				await this.#readAgain(ws, before);
			} catch (e) {
				// Its notes can't be read: back to the branch that's still on screen.
				await ws.switchBranch(from).catch(() => undefined);
				throw e;
			}
			this.sync = { kind: 'done', message: `On ${name}` };
		});
	}

	/** What every note says now. */
	#texts = () => new Map([...this.vault.files].map(([path, f]) => [path, f.source]));

	async createBranch(name: string) {
		await this.#run(`Creating ${name}`, async (ws) => {
			await ws.createBranch(name);
			this.sync = { kind: 'done', message: `Created and switched to ${name}` };
		});
	}

	// ------------------------------------------------------------------ cloud

	/** Sync the cloud vault soon (edits are batched; `0`: now). */
	#queueCloudSync(delay: number) {
		if (this.#cloudTimer) clearTimeout(this.#cloudTimer);
		// Not before the service said to try again.
		delay = Math.max(delay, this.#cloudHold - Date.now());
		// The tab editing the vault syncs it; the others just follow.
		if (this.follower) return;
		this.#cloudTimer = setTimeout(() => {
			this.#cloudTimer = null;
			void this.syncCloud({ auto: true });
		}, delay);
	}

	/** The sync running now, and for which vault. */
	#cloudRun: { ws: CloudWorkspace; done: Promise<void> } | null = null;
	/** The service asked us to wait until then. */
	#cloudHold = 0;
	/** Checks in a row that found nothing new (or failed): the pace slows while quiet. */
	#cloudQuiet = 0;
	/** When the last check started (successful or not). */
	#cloudLastCheck = 0;
	#shownConflicts = '';

	/**
	 * Exchange changes with the cloud service. Automatic runs stay quiet (a status in the
	 * sidebar); conflicts open the resolver, whose choices come back as
	 * `resolutions`.
	 */
	async syncCloud(options: CloudSyncOptions = {}): Promise<void> {
		const ws = this.cloud;
		if (!ws) return;
		if (this.follower) {
			if (!options.auto) this.#leading();
			return;
		}
		// One left over from the vault that was open before is no concern of this one.
		if (this.#cloudRun?.ws === ws) {
			const { done } = this.#cloudRun;
			// One at a time; an edit or a click during a sync runs another after it.
			if (!options.auto || ws.pending.length) {
				await done;
				return this.syncCloud(options);
			}
			return done;
		}
		if (options.auto && this.#cloudHold > Date.now()) return this.#queueCloudSync(0);
		// An automatic sync never reopens a conflict someone is looking at.
		if (options.auto && this.sync.kind === 'conflict') return;
		if (options.auto && typeof navigator !== 'undefined' && navigator.onLine === false) {
			this.cloudSync = { ...this.cloudSync, state: 'offline' };
			return;
		}
		const run = {
			ws,
			done: this.#syncCloud(ws, options).finally(() => {
				if (this.#cloudRun === run) this.#cloudRun = null;
				this.#tabs?.changed(ws.record.id);
			}),
		};
		this.#cloudRun = run;
		return run.done;
	}

	async #syncCloud(ws: CloudWorkspace, options: CloudSyncOptions) {
		this.cloudSync = { ...this.cloudSync, state: 'syncing' };
		this.#cloudLastCheck = Date.now();
		const name = ws.service.name;
		if (!options.auto) this.sync = { kind: 'busy', phase: `Syncing with ${name}` };
		/** Files a sync can't settle by itself: no use trying again straight away. */
		let stuck = new Set<string>();
		try {
			await this.flush();
			const outcome = await ws.sync(options.resolutions, (p) => {
				if (!options.auto && this.cloud === ws) this.sync = { kind: 'busy', phase: p.phase };
			});
			// Another vault is open now. (The same one opened again takes in what changed.)
			if (this.cloud?.record.id !== ws.record.id) return;
			await this.#applyCloud(this.cloud, outcome.changes);
			for (const path of outcome.attachments) this.#dropUrls(path);
			if (outcome.attachments.length) this.rev += 1;
			if (this.cloud !== ws) return;
			if (outcome.stopped) throw outcome.stopped.error;
			stuck = new Set([...outcome.conflicts, ...outcome.failed].map((f) => f.path));
			const busy = outcome.pulled + outcome.pushed + outcome.changes.length > 0;
			this.#cloudQuiet = busy || !options.auto ? 0 : this.#cloudQuiet + 1;
			this.cloudSync = {
				state: 'idle',
				pending: ws.pending.length,
				lastSync: ws.record.lastSync,
			};
			this.vaults = this.vaults.map((v) => (v.id === ws.record.id ? { ...ws.record } : v));
			this.cloudSync.conflicts = outcome.conflicts.length;
			const failed = outcome.failed[0];
			if (failed) {
				const more = outcome.failed.length - 1;
				const reason = failed.message.replace(`${name}: `, '').replace(`${failed.path} `, 'It ');
				this.cloudSync.state = 'error';
				this.cloudSync.message = `Couldn’t sync ${failed.path}${more ? ` and ${more} more` : ''}: ${reason} Everything else is up to date.`;
			}
			if (outcome.conflicts.length) {
				// Automatic syncs don't reopen conflicts someone chose to decide later.
				const key = outcome.conflicts
					.map((c) => c.path)
					.sort()
					.join('\n');
				if (!options.auto || key !== this.#shownConflicts) {
					this.#shownConflicts = key;
					this.sync = { kind: 'conflict', conflicts: outcome.conflicts };
				}
				return;
			}
			this.#shownConflicts = '';
			if (failed) {
				if (!options.auto)
					this.sync = { kind: 'error', message: `${name}: ${this.cloudSync.message}` };
			} else if (!options.auto) {
				const parts = [
					outcome.pulled && `${outcome.pulled} in`,
					outcome.pushed && `${outcome.pushed} out`,
				].filter(Boolean);
				this.sync = {
					kind: 'done',
					message: parts.length ? `Synced (${parts.join(', ')})` : `Up to date with ${name}`,
				};
			} else if (this.sync.kind === 'error' && this.sync.message.startsWith(`${name}:`))
				this.sync = { kind: 'idle' };
		} catch (e) {
			// Some other vault is open now: nothing to say about it here.
			if (this.cloud !== ws) return;
			// Unreachable or failing: back off like a quiet spell.
			this.#cloudQuiet += 1;
			if (e instanceof RemoteError && e.retryAfter) {
				this.#cloudHold = Date.now() + e.retryAfter;
				this.#queueCloudSync(0);
			}
			const offline =
				typeof navigator !== 'undefined' && navigator.onLine === false
					? true
					: e instanceof TypeError || (e as Error)?.name === 'TimeoutError';
			this.cloudSync = {
				...this.cloudSync,
				state: offline ? 'offline' : 'error',
				pending: ws.pending.length,
				message: offline ? 'Offline: edits upload when you reconnect' : describeCloudError(e, name),
			};
			// Being offline is normal on a phone; only a real failure (or a click) says so loudly.
			if (!options.auto || !offline)
				this.sync = {
					kind: 'error',
					message: offline
						? `${name}: couldn’t reach ${name}. Your edits are kept here and upload when you’re back online.`
						: `${name}: ${describeCloudError(e, name)}`,
				};
		} finally {
			if (this.cloud === ws) {
				if (this.sync.kind === 'busy') this.sync = { kind: 'idle' };
				// Edits made while syncing go up next.
				if (this.cloudSync.state === 'idle' && ws.pending.some((p) => !stuck.has(p)))
					this.#queueCloudSync(CLOUD_EDIT_DELAY);
			}
		}
	}

	/** Bring synced files into the open vault, merging with anything typed meanwhile. */
	async #applyCloud(ws: CloudWorkspace, changes: CloudChange[]) {
		const apply: { path: string; source: string | null }[] = [];
		for (const { path, source, was, base } of changes) {
			const now = this.vault.file(path)?.source ?? null;
			// Archives and files outside the notes folder are synced, but aren't notes.
			if (now === null && !inVault(this.layout, path)) continue;
			if (now === source) continue;
			if (now === was || now === null) {
				apply.push({ path, source });
				// Deleted here while it was changed there: the change wins, as it does in a sync.
				if (now !== was) this.#write(path, source, 'Sync');
				continue;
			}
			// Typed into and not saved yet, or deleted there: the edit stays.
			if (source === null || this.follower) continue;
			const merged = mergeText(was ?? '', now, source);
			if (merged.clean) this.#write(path, merged.text, 'Sync');
			// They overlap: the next sync merges both against what they started from.
			else await ws.rebase(path, base);
		}
		if (apply.length) this.#takeIn(apply);
	}

	/** Watch for moments to sync: coming back to the app, reconnecting, and every minute. */
	#watchCloud() {
		if (typeof window === 'undefined') return;
		const visible = () => document.visibilityState === 'visible';
		// Coming back to the app (or back online): check now, at the quick pace again,
		// unless a check ran moments ago (desktop focus changes are frequent).
		const back = () => {
			if (!this.cloud || !visible() || Date.now() - this.#cloudLastCheck < 30_000) return;
			this.#cloudQuiet = 0;
			void this.syncCloud({ auto: true });
		};
		document.addEventListener('visibilitychange', back);
		window.addEventListener('online', back);
		window.addEventListener('focus', back);
		// Checks while open slow down when nothing changes; see nextCheckDelay.
		setInterval(() => {
			const ws = this.cloud;
			if (!ws || !visible()) return;
			const wait = nextCheckDelay({
				base: ws.basePoll,
				quiet: this.#cloudQuiet,
				saveData: saveDataOn(),
			});
			if (Date.now() - this.#cloudLastCheck >= wait) void this.syncCloud({ auto: true });
		}, 15_000);
		// Leaving the app: upload what's waiting.
		window.addEventListener('pagehide', () => {
			if (this.cloud?.pending.length) void this.syncCloud({ auto: true });
		});
	}

	/** Make a vault from a cloud folder (after signing in or entering a password) and open it. */
	async connectCloud(
		cloud: Omit<CloudState, 'cursor' | 'pending'>,
		name?: string,
	): Promise<boolean> {
		this.loadError = null;
		const [{ CloudWorkspace }, { SERVICES }, { CLOUD_CONFIG }] = await Promise.all([
			import('$lib/sync/workspace'),
			import('$lib/sync/services'),
			import('./config'),
		]);
		const service = SERVICES[cloud.service].name;
		this.connecting = { phase: `Connecting to ${service}`, ratio: null };
		try {
			const record: VaultRecord & { cloud: CloudState } = {
				id: crypto.randomUUID(),
				name: name ?? (cloud.root.split('/').filter(Boolean).pop() || service),
				kind: 'cloud',
				provider: 'other',
				url: null,
				branch: null,
				corsProxy: null,
				author: { name: '', email: '' },
				credentials: null,
				layout: DEFAULT_LAYOUT,
				keywords: DEMO_KEYWORDS,
				log: {},
				createdAt: Date.now(),
				lastSync: null,
				cloud: { ...cloud, cursor: null, pending: [] },
			};
			const ws = await CloudWorkspace.create(record, CLOUD_CONFIG, (p) => (this.connecting = p));
			this.connecting = null;
			this.vaults = [...this.vaults, ws.record];
			await this.#activate(ws);
			return true;
		} catch (e) {
			this.loadError = `Couldn't open the ${service} folder: ${describeCloudError(e, service)}`;
			return false;
		} finally {
			this.connecting = null;
			this.loading = null;
		}
	}

	/** New sign-in or password for an existing cloud vault (same folder). */
	async reconnectCloud(id: string, patch: Partial<CloudState>) {
		const record = this.vaults.find((v) => v.id === id);
		if (!record?.cloud) return;
		const cloud = { ...$state.snapshot(record.cloud), ...patch };
		if (this.cloud?.record.id === id) await this.cloud.reconnect(patch);
		else {
			const { db } = await import('$lib/store/db');
			await db().vaults.update(id, { cloud });
		}
		this.vaults = this.vaults.map((v) => (v.id === id ? { ...v, cloud } : v));
		if (this.cloud?.record.id === id) void this.syncCloud();
	}

	dismissSync() {
		if (this.sync.kind !== 'busy') this.sync = { kind: 'idle' };
	}
}

/** A cloud sync failure, for people. */
export function describeCloudError(e: unknown, service = 'The service'): string {
	const err = e as { name?: string; status?: number; summary?: string; message?: string };
	if (e instanceof RemoteAuthError || err?.status === 401) return signedOut(service);
	if (e instanceof RemoteNotFound || err?.status === 404)
		return `The folder is no longer in ${service}. Was it moved or renamed?`;
	if (err?.summary?.includes('insufficient_space') || err?.status === 507)
		return `Your ${service} storage is full.`;
	if (err?.status === 429 || err?.status === 503)
		return `${service} asked us to slow down. Sync will try again shortly.`;
	if (err?.status === 403) return `${service} refused access to this folder.`;
	return (err?.message ?? String(e)).replace(`${service}: `, '');
}

const signedOut = (service: string) => `${service} signed you out. Reconnect to keep syncing.`;

/** Turn isomorphic-git and network failures into something a person can act on. */
export function describeGitError(e: unknown): string {
	const err = e as {
		code?: string;
		message?: string;
		data?: { statusCode?: number; reason?: string };
	};
	const status = err?.data?.statusCode;
	if (err?.code === 'HttpError' && (status === 401 || status === 403))
		return 'The git host refused access. Check the repository URL and that your token can read (and write) it.';
	if (err?.code === 'HttpError' && status === 404)
		return 'Repository not found. Check the URL, or add a token for private repositories.';
	if (err?.code === 'UserCanceledError')
		return 'Authentication is required. Add an access token for this repository.';
	if (err?.code === 'PushRejectedError')
		return 'The remote has commits you don’t have yet. Pull first, then push.';
	if (err?.message?.includes('Failed to fetch') || err?.message?.includes('NetworkError'))
		return 'Could not reach the git host or sync proxy. Check your connection and the proxy in Settings.';
	return err?.message ?? String(e);
}

export const app = new AppState();
