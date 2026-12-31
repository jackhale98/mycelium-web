/// A vault kept in a folder in Dropbox, OneDrive/SharePoint or on a WebDAV
/// server. The notes live in this browser (IndexedDB), so the vault opens
/// and edits offline; `sync()` exchanges changes with the service, merging
/// edits made on other devices.

import { INDEX_VERSION, scanFile } from '$lib/org';
import {
	db,
	fileKey,
	requestPersistence,
	type CachedFile,
	type CloudState,
	type VaultRecord,
} from '$lib/store/db';
import type { LoadProgress } from '$lib/git/workspace';
import { exclusive } from '$lib/store/lock';
import { mergeText, type Resolution } from '$lib/git/merge';
import { detectVault, inVault } from '$lib/vault/layout';
import type { VaultFile } from '$lib/vault/vault';
import { syncFolder, type Base, type SyncResult } from './engine';
import { RemoteAuthError, RemoteError, syncable } from './remote';
import {
	openClient,
	refreshTokens,
	SERVICES,
	type CloudClient,
	type CloudConfig,
	type OAuthTokens,
} from './services';

export { syncable };

export type CloudRecord = VaultRecord & { cloud: CloudState };

/** A file a sync changed in this browser's copy. */
export interface CloudChange {
	path: string;
	/** The text now (`null`: deleted), and the one it replaced. */
	source: string | null;
	was: string | null;
	/** What the service last had from here, to merge against if `source` can't be applied. */
	base: string;
}

export interface CloudSyncOutcome extends Pick<
	SyncResult,
	'conflicts' | 'pulled' | 'pushed' | 'failed' | 'stopped'
> {
	/** For the open vault to apply. */
	changes: CloudChange[];
	/** Attachments that changed in the service: any copy shown is out of date. */
	attachments: string[];
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class CloudWorkspace {
	readonly kind = 'cloud';
	#client: Promise<CloudClient> | null = null;
	/** Set when the vault is removed here: a sync still running stops, and stores nothing. */
	#removed = new AbortController();
	/** Uploads whose answer never came (see `SyncInput.sent`). */
	#sent = new Map<string, string>();
	/** Files that aren't UTF-8: shown, but never written. */
	readonly unreadable = new Set<string>();

	private constructor(
		public record: CloudRecord,
		readonly config: CloudConfig,
		readonly fetcher?: typeof fetch,
	) {}

	static open(record: VaultRecord, config: CloudConfig, fetcher?: typeof fetch): CloudWorkspace {
		if (!record.cloud) throw new Error('This vault has no cloud connection.');
		return new CloudWorkspace(record as CloudRecord, config, fetcher);
	}

	/** A new vault from a cloud folder: download it, detect its layout, save the record. */
	static async create(
		record: CloudRecord,
		config: CloudConfig,
		onProgress?: (p: LoadProgress) => void,
		fetcher?: typeof fetch,
	): Promise<CloudWorkspace> {
		const ws = new CloudWorkspace(record, config, fetcher);
		await db().vaults.put(record);
		try {
			await ws.#download(onProgress);
			const files = await db().files.where('vaultId').equals(record.id).toArray();
			Object.assign(record, detectVault(files));
			// Indexed with the default keywords during download: index again with the vault's own.
			await ws.clearCache();
			await db().vaults.put(record);
		} catch (e) {
			await ws.destroy();
			throw e;
		}
		void requestPersistence();
		return ws;
	}

	/** The first download. What has arrived is kept, so trying again carries on from there. */
	async #download(onProgress?: (p: LoadProgress) => void) {
		for (let failures = 0; ;) {
			const { stopped, pulled } = await this.sync(undefined, onProgress);
			if (!stopped) return;
			const e = stopped.error;
			if (e instanceof RemoteAuthError) throw e;
			failures = pulled ? 1 : failures + 1;
			if (failures > 3) throw e;
			onProgress?.({ phase: 'Waiting to continue', ratio: null });
			const asked = e instanceof RemoteError ? (e.retryAfter ?? 0) : 0;
			await wait(Math.min(60_000, Math.max(asked, failures * 2000)));
		}
	}

	get service() {
		return SERVICES[this.record.cloud.service];
	}

	/**
	 * How often to look for changes while the app is open (before slowing down
	 * when quiet). WebDAV servers that list cheaply — Nextcloud/ownCloud, which
	 * skip unchanged folders, or servers answering one whole-tree request — are
	 * checked every 2 minutes; others every 5.
	 */
	get basePoll(): number {
		const { service, cursor } = this.record.cloud;
		if (service !== 'webdav') return SERVICES[service].poll;
		try {
			const tree = (
				JSON.parse(cursor ?? '') as { tree?: { trusted?: boolean; infinity?: boolean } }
			).tree;
			if (tree?.trusted || tree?.infinity) return 120_000;
		} catch {
			/* not listed yet */
		}
		return SERVICES.webdav.poll;
	}

	/** The service's client (made once). */
	client(): Promise<CloudClient> {
		this.#client ??= openClient(this.record.cloud, (force) => this.#token(force), this.fetcher);
		return this.#client;
	}

	#refreshing: Promise<void> | null = null;

	/** A valid access token, refreshed shortly before it expires (or when `force`d). */
	async #token(force = false): Promise<string> {
		const c = this.record.cloud;
		const stale = !!c.expiresAt && c.expiresAt - 60_000 < Date.now();
		if ((force || stale) && c.refreshToken) {
			// Parallel requests share one refresh.
			this.#refreshing ??= this.#refresh().finally(() => (this.#refreshing = null));
			await this.#refreshing;
		}
		return this.record.cloud.accessToken ?? '';
	}

	async #refresh() {
		// Another tab may have renewed it already.
		const saved = (await db().vaults.get(this.record.id))?.cloud;
		if (saved && saved.accessToken !== this.record.cloud.accessToken) {
			this.record.cloud = { ...this.record.cloud, ...signIn(saved) };
			if (!saved.expiresAt || saved.expiresAt - 60_000 > Date.now()) return;
		}
		let next: OAuthTokens;
		try {
			next = await refreshTokens(this.record.cloud, this.config, this.fetcher);
		} catch (e) {
			// Offline isn't signed out.
			if (e instanceof TypeError || (e as Error)?.name === 'TimeoutError') throw e;
			const status = /^HTTP (429|5\d\d)$/.exec((e as Error)?.message ?? '')?.[1];
			if (status)
				throw new RemoteError(Number(status), 'Couldn’t renew the sign-in.', this.service.name);
			throw new RemoteAuthError(`${this.service.name} signed you out.`);
		}
		await this.#updateCloud({
			accessToken: next.accessToken,
			refreshToken: next.refreshToken ?? this.record.cloud.refreshToken ?? null,
			expiresAt: next.expiresAt,
		});
	}

	/**
	 * Change the stored connection. What's stored counts, not this copy of it: another
	 * tab may have saved since, or removed the vault (then it stays removed).
	 */
	async #updateCloud(
		patch: Partial<CloudState> | ((now: CloudState) => Partial<CloudState>),
		record: Partial<VaultRecord> = {},
	) {
		await db().transaction('rw', db().vaults, async () => {
			const now = (await db().vaults.get(this.record.id))?.cloud;
			if (!now) return;
			const cloud = { ...now, ...(typeof patch === 'function' ? patch(now) : patch) };
			await db().vaults.update(this.record.id, { ...record, cloud });
			this.record.cloud = cloud;
			Object.assign(this.record, record);
		});
	}

	/** New sign-in or password for the same folder. */
	async reconnect(patch: Partial<CloudState>) {
		this.#client = null;
		await this.#updateCloud(patch);
	}

	get pending(): string[] {
		return this.record.cloud.pending;
	}

	/** The vault's files from this browser's copy (downloading it first if it's never synced). */
	async load(onProgress?: (p: LoadProgress) => void): Promise<VaultFile[]> {
		// Never synced (a first download that left some files out still counts).
		if (this.record.cloud.cursor === null && !this.record.lastSync) {
			const { stopped } = await this.sync(undefined, onProgress);
			if (stopped) throw stopped.error;
		}
		this.unreadable.clear();
		for (const b of await db().syncbase.where('vaultId').equals(this.record.id).toArray())
			if (b.encoding === 'other') this.unreadable.add(b.path);
		onProgress?.({ phase: 'Opening vault', ratio: null });
		const cached = await db().files.where('vaultId').equals(this.record.id).toArray();
		const out: VaultFile[] = [];
		const fresh: CachedFile[] = [];
		for (const f of cached) {
			if (!inVault(this.record.layout, f.path)) continue;
			if (!f.index || f.indexVersion !== INDEX_VERSION) {
				const index = scanFile(f.path, f.source, this.record.keywords);
				fresh.push({ ...f, index, indexVersion: INDEX_VERSION });
				out.push({ path: f.path, source: f.source, index });
			} else out.push({ path: f.path, source: f.source, index: f.index });
		}
		// Here the stored text is the vault's copy itself: store just the new
		// index, and only where the text is still what was indexed (another tab
		// may have saved since it was read).
		if (fresh.length)
			await db().transaction('rw', db().files, async () => {
				for (const f of fresh) {
					const now = await db().files.get(f.key);
					if (now?.source === f.source)
						await db().files.update(f.key, { index: f.index, indexVersion: INDEX_VERSION });
				}
			});
		return out;
	}

	/** Keep edits in this browser and mark them for upload on the next sync. */
	async save(changes: { path: string; source: string | null; file?: VaultFile }[]): Promise<void> {
		// Both or neither: an edit that isn't marked would never upload.
		await db().transaction('rw', db().files, db().vaults, async () => {
			if (!(await db().vaults.get(this.record.id))) return;
			await this.cache(changes);
			await this.#updateCloud((now) => ({
				pending: [...new Set([...now.pending, ...changes.map((c) => c.path)])],
			}));
		});
	}

	async cache(changes: { path: string; source: string | null; file?: VaultFile }[]) {
		await db().transaction('rw', db().files, async () => {
			for (const c of changes) {
				const key = fileKey(this.record.id, c.path);
				if (c.source === null) await db().files.delete(key);
				else await db().files.put(this.#cached(c.path, c.source, c.file));
			}
		});
	}

	#cached(path: string, source: string, file?: VaultFile): CachedFile {
		return {
			key: fileKey(this.record.id, path),
			vaultId: this.record.id,
			path,
			oid: '',
			source,
			index: file?.index ?? scanFile(path, source, this.record.keywords),
			indexVersion: INDEX_VERSION,
		};
	}

	/**
	 * Exchange changes with the service. Runs one at a time, whichever tab asks;
	 * `resolutions` are what was chosen for files that conflicted last time.
	 */
	sync(
		resolutions?: Map<string, Resolution>,
		onProgress?: (p: LoadProgress) => void,
	): Promise<CloudSyncOutcome> {
		return exclusive(`sync-${this.record.id}`, () => this.#sync(resolutions, onProgress));
	}

	async #sync(
		resolutions?: Map<string, Resolution>,
		onProgress?: (p: LoadProgress) => void,
	): Promise<CloudSyncOutcome> {
		const id = this.record.id;
		// Another tab may have synced or saved since this one read the record.
		const stored = await db().vaults.get(id);
		if (!stored?.cloud) throw new Error('This vault was removed.');
		this.record.cloud = stored.cloud;
		const { root, cursor, pending } = stored.cloud;
		/** The local texts this sync worked from. */
		const read = new Map<string, string | null>();
		const bases = new Map(
			(await db().syncbase.where('vaultId').equals(id).toArray()).map((b) => [
				b.path,
				{ rev: b.rev, source: b.source, encoding: b.encoding } satisfies Base,
			]),
		);
		const result = await syncFolder({
			api: await this.client(),
			caseSensitive: this.service.caseSensitive,
			root,
			cursor,
			pending,
			include: syncable,
			resolutions,
			sent: this.#sent,
			signal: this.#removed.signal,
			onProgress: (phase, ratio) => onProgress?.({ phase, ratio }),
			store: {
				local: async (path) => {
					const text = (await db().files.get(fileKey(id, path)))?.source ?? null;
					if (!read.has(path)) read.set(path, text);
					return text;
				},
				paths: async () =>
					(await db().files.where('vaultId').equals(id).toArray()).map((f) => f.path),
				bases: async () => bases,
			},
		});
		const changes: CloudChange[] = [];
		await db().transaction('rw', db().files, db().syncbase, db().vaults, async () => {
			const vault = await db().vaults.get(id);
			// Removed while it ran: leave nothing behind.
			if (!vault?.cloud) return;
			const now = async (path: string) => (await db().files.get(fileKey(id, path)))?.source ?? null;
			/** What a file was here when this sync took it into account. */
			const seen = (path: string) =>
				(pending.includes(path) ? read.get(path) : bases.get(path)?.source) ?? null;
			// Saved here while it ran: still to upload.
			const edited = new Set<string>();
			for (const path of vault.cloud.pending)
				if (!pending.includes(path) || (read.has(path) && (await now(path)) !== read.get(path)))
					edited.add(path);
			const nextBases = new Map(result.bases);
			// The last write to a path is the one that counts.
			for (const [path, source] of new Map(result.writes.map((w) => [w.path, w.source]))) {
				const was = await now(path);
				const change = { path, source, was, base: seen(path) ?? '' };
				if (edited.has(path) && was !== null) {
					// Keep both. (If it's gone there, what was saved goes up as a new file.)
					if (source === null) continue;
					const merged = mergeText(change.base, was, source);
					if (!merged.clean) {
						// They overlap: the next sync merges both against what they started from.
						nextBases.set(path, {
							...result.bases.get(path)!,
							rev: 'stale',
							source: change.base,
						});
						continue;
					}
					change.source = merged.text;
				}
				if (change.source === null) await db().files.delete(fileKey(id, path));
				else await db().files.put(this.#cached(path, change.source));
				changes.push(change);
			}
			for (const [path, base] of nextBases) {
				const key = fileKey(id, path);
				if (base) await db().syncbase.put({ key, vaultId: id, path, ...base });
				else await db().syncbase.delete(key);
				if (base?.encoding === 'other') this.unreadable.add(path);
				else this.unreadable.delete(path);
			}
			await this.#updateCloud(
				{ cursor: result.cursor, pending: [...new Set([...result.pending, ...edited])] },
				result.stopped ? {} : { lastSync: Date.now() },
			);
		});
		const { conflicts, pulled, pushed, failed, stopped } = result;
		return {
			changes,
			attachments: await this.#staleBlobs(result, stored.lastSync ?? 0).catch(() => []),
			conflicts,
			pulled,
			pushed,
			failed,
			...(stopped ? { stopped } : {}),
		};
	}

	/** Drop cached attachments that changed in the service since they were fetched. */
	async #staleBlobs({ others, full, stopped }: SyncResult, lastSync: number): Promise<string[]> {
		if (stopped || (!others.length && !full)) return [];
		const fold = (p: string) => (this.service.caseSensitive ? p : p.toLowerCase());
		const listed = new Map(others.map((o) => [fold(o.path), o.rev]));
		const stale: string[] = [];
		for (const blob of await db().blobs.where('vaultId').equals(this.record.id).toArray()) {
			const parts = fold(blob.path).split('/');
			// Hidden folders aren't listed.
			if (parts.some((p) => p.startsWith('.'))) continue;
			const rev = listed.get(parts.join('/'));
			let keep: boolean;
			if (full) {
				// Everything is listed, changed or not, so versions are compared. A copy
				// fetched since the last sync is this version.
				keep = !!rev && (blob.rev ?? (blob.fetchedAt > lastSync ? rev : null)) === rev;
				if (keep && !blob.rev) await db().blobs.update(blob.key, { rev: rev! });
			} else keep = !parts.some((_, i) => listed.has(parts.slice(0, i + 1).join('/')));
			if (keep) continue;
			await db().blobs.delete(blob.key);
			stale.push(blob.path);
		}
		return stale;
	}

	/**
	 * Merge the next upload of `path` against `base` instead of the last-synced
	 * text: for an edit that overlapped a change sync just brought in.
	 */
	async rebase(path: string, base: string): Promise<void> {
		const key = fileKey(this.record.id, path);
		await db().transaction('rw', db().syncbase, db().vaults, async () => {
			const { encoding } = (await db().syncbase.get(key)) ?? {};
			await db().syncbase.put({
				key,
				vaultId: this.record.id,
				path,
				rev: 'stale',
				source: base,
				encoding,
			});
			await this.#updateCloud((now) => ({ pending: [...new Set([...now.pending, path])] }));
		});
	}

	/** A text file outside the vault's notes (an archive file) from this browser's copy, or `null`. */
	async readText(path: string): Promise<string | null> {
		return (await db().files.get(fileKey(this.record.id, path)))?.source ?? null;
	}

	/**
	 * A binary file (image, attachment): from this browser's cache, else from
	 * the service (then cached). `null` if it isn't there or can't be reached.
	 */
	async readBytes(path: string): Promise<Uint8Array | null> {
		const key = fileKey(this.record.id, path);
		const hit = await db().blobs.get(key);
		if (hit) return new Uint8Array(await hit.data.arrayBuffer());
		try {
			const bytes = await (await this.client()).downloadBytes(`${this.record.cloud.root}/${path}`);
			await db().blobs.put({
				key,
				vaultId: this.record.id,
				path,
				data: new Blob([bytes as unknown as BlobPart]),
				fetchedAt: Date.now(),
			});
			return bytes;
		} catch {
			return null;
		}
	}

	/** Add a binary file: uploaded straight away (attachments need a connection). */
	async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
		await (await this.client()).uploadBytes(`${this.record.cloud.root}/${path}`, bytes);
		await db().blobs.put({
			key: fileKey(this.record.id, path),
			vaultId: this.record.id,
			path,
			data: new Blob([bytes as unknown as BlobPart]),
			fetchedAt: Date.now(),
		});
	}

	async updateRecord(patch: Partial<VaultRecord>) {
		Object.assign(this.record, patch);
		await db().vaults.update(this.record.id, patch);
	}

	/** Forget parsed indexes (keeping the texts, which may hold edits not yet uploaded). */
	async clearCache(): Promise<void> {
		await db().transaction('rw', db().files, async () => {
			const files = await db().files.where('vaultId').equals(this.record.id).toArray();
			await db().files.bulkPut(
				files.map((f) => ({ ...f, index: undefined as unknown as CachedFile['index'] })),
			);
		});
	}

	/**
	 * Start the index afresh, and have the next sync compare every file with the
	 * service instead of asking what changed. A copy that went missing here is
	 * downloaded again, and text here that was never sent counts as an edit (so
	 * it's uploaded, or merged). `load` then indexes every note again.
	 */
	async resync(): Promise<{ edited: string[] }> {
		const edited: string[] = [];
		await db().transaction('rw', db().files, db().syncbase, db().vaults, async () => {
			const mine = { vaultId: this.record.id };
			const files = new Map((await db().files.where(mine).toArray()).map((f) => [f.path, f]));
			const bases = new Map((await db().syncbase.where(mine).toArray()).map((b) => [b.path, b]));
			const pending = (await db().vaults.get(this.record.id))?.cloud?.pending ?? [];
			for (const [path, base] of bases)
				if (!files.has(path) && !pending.includes(path)) await db().syncbase.delete(base.key);
			for (const [path, file] of files) {
				const base = bases.get(path);
				// (One that isn't UTF-8 is never sent.)
				if (pending.includes(path) || base?.encoding === 'other') continue;
				if (base?.source !== file.source) edited.push(path);
			}
			await this.#updateCloud((now) => ({
				cursor: null,
				pending: [...new Set([...now.pending, ...edited])],
			}));
			// No notes where the layout says: they were moved to another folder.
			if (files.size && ![...files.keys()].some((p) => inVault(this.record.layout, p)))
				await this.updateRecord({ layout: detectVault([...files.values()]).layout });
		});
		await this.clearCache();
		return { edited };
	}

	/** Forget the vault here. The folder in the service is untouched. */
	async destroy(): Promise<void> {
		const id = this.record.id;
		this.#removed.abort();
		await db().transaction('rw', [db().files, db().syncbase, db().vaults, db().blobs], async () => {
			await db().files.where('vaultId').equals(id).delete();
			await db().blobs.where('vaultId').equals(id).delete();
			await db().syncbase.where('vaultId').equals(id).delete();
			await db().vaults.delete(id);
		});
	}
}

/** Just the sign-in of a connection. */
const signIn = ({ accessToken, refreshToken, expiresAt }: CloudState) => ({
	accessToken,
	refreshToken,
	expiresAt,
});
