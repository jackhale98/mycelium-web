/// Two-way sync between a vault's local copy and a folder in a file service
/// (Dropbox, OneDrive, WebDAV).
///
/// Each file remembers the service's version and the text it last agreed on
/// (its base). A sync first takes what changed remotely since the last cursor:
/// files not edited here are replaced; files edited on both sides get a
/// three-way merge against the base, like git, and only real overlaps come
/// back as conflicts. Then local edits are uploaded against the base's
/// revision, so a write that races another device fails instead of
/// overwriting it, and the next round merges it.
///
/// A file that can't be synced (a name the service refuses, say) is reported
/// and tried again next time; the others go ahead. When the service itself
/// fails, what was done so far is still returned, so it needn't be done again.

import type { FileConflict } from '$lib/git/repo';
import { applyResolution, mergeText, type Resolution } from '$lib/git/merge';
import { NotUtf8 } from '$lib/vault/files';
import {
	CursorExpired,
	pool,
	RemoteConflict,
	RemoteError,
	RemoteNotFound,
	type RemoteEntry,
	type RemoteFiles,
	type RemoteListing,
	type RemoteText,
} from './remote';

export interface Base {
	rev: string;
	source: string;
	/** Starts with a byte order mark (written back on upload), or isn't UTF-8 (never uploaded). */
	encoding?: 'bom' | 'other' | undefined;
}

/** The local side: current texts and the last-synced bases. */
export interface SyncStore {
	/** The local text, or `null` if the file doesn't exist here. */
	local(path: string): Promise<string | null>;
	/** Every local path. */
	paths(): Promise<string[]>;
	bases(): Promise<Map<string, Base>>;
}

export interface SyncInput {
	api: RemoteFiles;
	store: SyncStore;
	/** The vault folder in the service (`''` or `/Notes`). */
	root: string;
	cursor: string | null;
	/** Paths edited here and not yet uploaded. */
	pending: Iterable<string>;
	/** Which paths belong to the vault (e.g. `.org` files under the notes folder). */
	include: (path: string) => boolean;
	/** What was chosen in the conflict resolver, by path. */
	resolutions?: Map<string, Resolution> | undefined;
	/**
	 * Uploads whose answer never came, kept by the caller from one sync to the
	 * next: if the service has that text, it's our own edit, not someone else's.
	 */
	sent?: Map<string, string> | undefined;
	/** Give up (the vault was closed or removed): nothing more is sent. */
	signal?: AbortSignal | undefined;
	onProgress?: ((phase: string, ratio: number | null) => void) | undefined;
	/** WebDAV servers usually tell `A.org` and `a.org` apart; Dropbox and OneDrive don't. */
	caseSensitive?: boolean | undefined;
}

export interface SyncResult {
	/** Local files to write (`null`: delete). */
	writes: { path: string; source: string | null }[];
	/** Bases to save (`null`: forget). */
	bases: Map<string, Base | null>;
	/** Where the next sync picks up in the service's change list. */
	cursor: string | null;
	pending: string[];
	conflicts: FileConflict[];
	pulled: number;
	pushed: number;
	/** Files that couldn't be synced, and why. They're tried again next time. */
	failed: { path: string; message: string }[];
	/** Whether the service listed everything, not only what changed. */
	full: boolean;
	/** Files in that list which sync leaves alone (pictures, attachments). `null`: deleted. */
	others: { path: string; rev: string | null }[];
	/** Why the sync stopped early (offline, signed out, too many requests), if it did. */
	stopped?: { error: unknown };
}

export async function syncFolder(input: SyncInput): Promise<SyncResult> {
	const { api, store, root, include } = input;
	const lower = input.caseSensitive ? (p: string) => p : (p: string) => p.toLowerCase();
	const rootLower = lower(root);
	const abs = (path: string) => `${root}/${path}`;
	const progress = input.onProgress ?? (() => undefined);

	const bases = await store.bases();
	const pending = new Set(input.pending);
	const out: SyncResult = {
		writes: [],
		bases: new Map(),
		cursor: input.cursor,
		pending: [],
		conflicts: [],
		pulled: 0,
		pushed: 0,
		failed: [],
		full: false,
		others: [],
	};
	const base = (path: string): Base | null =>
		out.bases.has(path) ? out.bases.get(path)! : (bases.get(path) ?? null);
	const local = async (path: string): Promise<string | null> => {
		const written = out.writes.findLast((w) => w.path === path);
		return written ? written.source : store.local(path);
	};

	// Dropbox and OneDrive paths are case-insensitive; keep the spelling this vault already uses.
	const known = new Map<string, string>();
	for (const p of [...bases.keys(), ...(await store.paths()), ...pending]) known.set(lower(p), p);
	const relative = (entry: RemoteEntry): string | null => {
		if (rootLower && !entry.pathLower.startsWith(`${rootLower}/`)) return null;
		const rel = entry.path.slice(root.length + 1);
		return known.get(lower(rel)) ?? rel;
	};

	// ------------------------------------------------------------ pull
	progress('Checking for changes', null);
	let listing: RemoteListing;
	try {
		listing = await api.listAll(input.cursor ? { cursor: input.cursor } : { path: root });
	} catch (e) {
		// An expired cursor: start over from a full listing.
		if (!(e instanceof CursorExpired)) throw e;
		listing = await api.listAll({ path: root });
		listing.complete = true;
	}
	const full = !input.cursor || !!listing.complete;
	out.full = full;

	// The list may mention a file more than once, in order (deleted, then made
	// again): what counts is how it ended up.
	const latest = new Map<string, { path: string; entry: RemoteEntry | null }>();
	for (const entry of listing.entries) {
		const path = relative(entry);
		if (path === null || !path) continue;
		if (entry.tag === 'deleted') {
			// A deleted folder takes everything under it.
			const at = lower(path);
			const gone = (p: string) => p === at || p.startsWith(`${at}/`);
			for (const p of bases.keys())
				if (gone(lower(p))) latest.set(lower(p), { path: p, entry: null });
			for (const [key, f] of latest) if (gone(key)) latest.set(key, { path: f.path, entry: null });
			if (!include(path)) out.others.push({ path, rev: null });
			continue;
		}
		if (entry.tag !== 'file') continue;
		if (include(path)) latest.set(lower(path), { path, entry });
		else out.others.push({ path, rev: entry.rev ?? '' });
	}
	// A full listing shows what exists: anything we had that's gone was deleted.
	if (full)
		for (const p of bases.keys())
			if (!latest.has(lower(p))) latest.set(lower(p), { path: p, entry: null });

	const changed: { path: string; entry: RemoteEntry }[] = [];
	const deleted: string[] = [];
	for (const { path, entry } of latest.values())
		if (!entry) {
			if (bases.has(path)) deleted.push(path);
		}
		// Skip our own upload coming back, and anything else we already have.
		else if (!entry.rev || bases.get(path)?.rev !== entry.rev) changed.push({ path, entry });

	/** A file from the service, or `null` if it isn't there. */
	const download = (path: string, listed?: string): Promise<RemoteText | null> =>
		api.download(path, listed).catch((e) => {
			if (e instanceof RemoteNotFound) return null;
			throw e;
		});
	/** Note why one file failed and carry on, unless the service (or connection) is what failed. */
	const fail = (path: string, e: unknown) => {
		if (!(e instanceof NotUtf8) && (!(e instanceof RemoteError) || e.busy)) throw e;
		out.failed.push({ path, message: e.message });
	};
	/** Run a stage. After it stops early, the result says so and later stages are skipped. */
	const stage = async <T>(items: T[], size: number, task: (item: T) => Promise<void>) => {
		if (out.stopped) return;
		try {
			await pool(items, size, async (item) => {
				input.signal?.throwIfAborted();
				await task(item);
			});
		} catch (error) {
			out.stopped = { error };
		}
	};

	/**
	 * Fold the service's version of a file into the local one. Files not edited
	 * here take theirs; edits on both sides are merged against the base.
	 */
	const conflicted = new Set<string>();
	const reconcile = async (path: string, remote: RemoteText) => {
		const theirs: Base = {
			rev: remote.rev,
			source: remote.text,
			encoding: remote.unreadable ? 'other' : remote.bom ? 'bom' : undefined,
		};
		const ours = await local(path);
		if (!pending.has(path) || ours === null) {
			// Not edited here, or deleted here and edited there: keep their version.
			if (ours !== remote.text) out.writes.push({ path, source: remote.text });
			pending.delete(path);
			out.bases.set(path, theirs);
			out.pulled += 1;
			return;
		}
		// Edited here, but what's there can't be merged with without damaging it.
		if (remote.unreadable) throw new NotUtf8(path);
		const from = input.sent?.get(path) === remote.text ? remote.text : (base(path)?.source ?? '');
		const resolved = applyResolution(input.resolutions?.get(path), ours, remote.text);
		const merged =
			resolved !== null
				? { clean: true, text: resolved, hunks: [] }
				: mergeText(from, ours, remote.text);
		if (!merged.clean) {
			// Stays pending against the old base, so every sync offers it again until resolved.
			conflicted.add(path);
			out.conflicts.push({ path, base: from, ours, theirs: remote.text, hunks: merged.hunks });
			return;
		}
		if (merged.text !== ours) out.writes.push({ path, source: merged.text });
		if (merged.text === remote.text) pending.delete(path);
		out.bases.set(path, theirs);
		out.pulled += 1;
	};

	let done = 0;
	await stage(changed, 6, async ({ path, entry }) => {
		try {
			const remote = await download(entry.path, entry.rev);
			// If it's gone since it was listed, the next sync hears about it.
			if (remote) await reconcile(path, { ...remote, rev: remote.rev || entry.rev! });
		} catch (e) {
			fail(path, e);
		}
		done += 1;
		if (changed.length > 4) progress('Downloading', done / changed.length);
	});

	for (const path of deleted) {
		if (pending.has(path)) {
			// Edited here, deleted there: keep the edit (it uploads as a new file).
			out.bases.set(path, null);
			continue;
		}
		if ((await local(path)) !== null) {
			out.writes.push({ path, source: null });
			out.pulled += 1;
		}
		out.bases.set(path, null);
	}
	// If something is still to be fetched, look again from the same place next
	// time (what did arrive is recognised by its version).
	if (!out.stopped && !out.failed.length) out.cursor = listing.cursor;

	// ------------------------------------------------------------ push
	/** Upload (or delete) one file against its base revision. */
	const push = async (path: string) => {
		const text = await local(path);
		const prior = base(path);
		if (text === null) {
			if (prior) await api.delete(abs(path), prior.rev);
			out.bases.set(path, null);
		} else if (!prior || prior.source !== text) {
			if (prior?.encoding === 'other') throw new NotUtf8(path);
			// Perhaps not UTF-8 either: copies kept before that was noted don't say.
			if (prior?.source.includes('\uFFFD')) {
				const there = await download(abs(path));
				if (there?.unreadable) throw new NotUtf8(path);
			}
			input.sent?.set(path, text);
			const { rev } = await api.upload(
				abs(path),
				text,
				prior?.rev ?? null,
				prior?.encoding === 'bom',
			);
			input.sent?.delete(path);
			out.bases.set(path, { rev, source: text, encoding: prior?.encoding });
		}
		pending.delete(path);
		out.pushed += 1;
	};
	const uploads = [...pending].filter(
		(p) => !conflicted.has(p) && !out.failed.some((f) => f.path === p),
	);
	done = 0;
	await stage(uploads, 4, async (path) => {
		try {
			try {
				await push(path);
			} catch (e) {
				if (!(e instanceof RemoteConflict)) throw e;
				// The service has a newer version than our base (another device, or a
				// change since the listing): merge it now and try once more.
				const remote = await download(abs(path));
				if (remote) await reconcile(path, remote);
				else out.bases.set(path, null);
				if (pending.has(path) && !conflicted.has(path)) await push(path);
			}
		} catch (e) {
			if (e instanceof RemoteConflict)
				out.failed.push({ path, message: `${path} keeps changing elsewhere.` });
			else fail(path, e);
		}
		done += 1;
		if (uploads.length > 4) progress('Uploading', done / uploads.length);
	});
	out.pending = [...pending];
	return out;
}
