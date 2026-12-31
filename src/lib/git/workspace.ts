/// A git-backed vault in the browser: repository storage (LightningFS on
/// IndexedDB), the parsed-file cache, and what the app does with them.
///
/// Edits autosave to the working tree and are tracked as uncommitted
/// changes; the person reviews them, writes a message and commits. Pull and
/// push are separate, explicit actions — this is git, not a sync service.

import './polyfill';
import LightningFS from '@isomorphic-git/lightning-fs';
import git from 'isomorphic-git';
import http from 'isomorphic-git/http/web';
import { INDEX_VERSION, scanFile } from '$lib/org';
import { db, fileKey, requestPersistence, type CachedFile, type VaultRecord } from '$lib/store/db';
import {
	DEFAULT_LAYOUT,
	detectKeywords,
	detectVault,
	inVault,
	type VaultLayout,
} from '$lib/vault/layout';
import type { VaultFile } from '$lib/vault/vault';
import { exclusive } from '$lib/store/lock';
import { decodeText, isTextPath } from '$lib/vault/files';
import type { Resolution } from './merge';
import {
	GitRepo,
	type FileConflict,
	type Progress,
	type PullResult,
	type PushResult,
} from './repo';

const DIR = '/repo';

export interface LoadProgress {
	phase: string;
	/** 0–1 when known. */
	ratio: number | null;
}

export type FileStatus = { path: string; status: 'added' | 'modified' | 'deleted' };

/** Pull results that change files carry the new texts for the vault to apply. */
export type WorkspacePull =
	| Exclude<PullResult, { status: 'pulled' } | { status: 'merged' }>
	| {
			status: 'pulled' | 'merged';
			changes: { path: string; source: string | null }[];
			/** Everything that changed, pictures and other files included. */
			paths: string[];
			/** The notes turned out to be in another folder: read the vault again. */
			moved: boolean;
	  };

export type { FileConflict, PushResult };

function fsFor(id: string, wipe = false) {
	return new LightningFS(`mycelium-repo-${id}`, wipe ? { wipe: true } : undefined);
}

const isOrg = (path: string) => path.toLowerCase().endsWith('.org');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const yieldToUi = () => new Promise((r) => setTimeout(r, 0));
const hash = async (content: string | Uint8Array) => (await git.hashBlob({ object: content })).oid;

export class Workspace {
	readonly kind = 'git';
	readonly repo: GitRepo;
	/** Uncommitted paths (persisted with the vault record). */
	#dirty: Set<string>;

	private constructor(public record: VaultRecord) {
		this.#dirty = new Set(record.dirty ?? []);
		this.repo = new GitRepo(
			fsFor(record.id),
			http,
			DIR,
			{
				url: record.url,
				provider: record.provider,
				branch: record.branch,
				corsProxy: record.corsProxy,
				author: record.author,
			},
			() => this.record.credentials,
		);
	}

	static open(record: VaultRecord): Workspace {
		return new Workspace(record);
	}

	/** Clone a remote vault, detect its layout and save it. */
	static async create(
		record: VaultRecord,
		onProgress?: (p: LoadProgress) => void,
	): Promise<Workspace> {
		const ws = new Workspace(record);
		record.remoteBranches = await ws.repo.clone((p: Progress) =>
			onProgress?.({ phase: p.phase, ratio: p.total ? p.loaded / p.total : null }),
		);
		await ws.#detect();
		return ws;
	}

	/** Create a local-only vault (no remote) from files, as one initial commit. */
	static async createLocal(
		record: VaultRecord,
		files: Record<string, string>,
		message: string,
	): Promise<Workspace> {
		const ws = new Workspace(record);
		await ws.repo.init(
			Object.entries(files).map(([path, content]) => ({ path, content })),
			message,
		);
		await ws.#detect();
		return ws;
	}

	async #detect() {
		const { layout, keywords } = await this.#look();
		this.record.layout = layout;
		this.record.keywords = keywords;
		this.record.branch = await this.repo.branch();
		await db().vaults.put(this.record);
		void requestPersistence();
	}

	/** What the committed org files suggest: where the notes are, and the TODO keywords. */
	async #look() {
		const files: { path: string; source: string }[] = [];
		for (const [path, oid] of await this.repo.files(isOrg))
			files.push({ path, source: await this.repo.readBlob(oid) });
		return detectVault(files);
	}

	/**
	 * The files were replaced: are the notes still where the layout says? A branch
	 * may keep them in another folder (or a pull have moved them, or brought the
	 * first ones), and then none would be found. Where they are is looked for only
	 * if so: a layout that finds notes stays, as it may have been set by hand.
	 */
	async #relocate(had: boolean, from?: string): Promise<boolean> {
		const org = [...(await this.repo.files(isOrg)).keys()];
		const finds = (l: VaultLayout | undefined) => !!l && org.some((p) => inVault(l, p));
		const now = this.record.layout;
		const branch = await this.repo.branch();
		const known = this.record.layouts?.[branch];
		const patch: Partial<VaultRecord> = {};
		if (from && finds(known)) patch.layout = known!;
		else if (org.length && (!finds(now) || (!had && same(now, DEFAULT_LAYOUT)))) {
			const { layout, keywords } = await this.#look();
			patch.layout = layout;
			// The first notes: nobody chose the keywords yet.
			if (!had && same(this.record.keywords, detectKeywords([]))) patch.keywords = keywords;
		}
		const moved = !!patch.layout && !same(patch.layout, now);
		if (from && (moved || this.record.layouts))
			patch.layouts = { ...this.record.layouts, [from]: now };
		await this.updateRecord(patch);
		if (patch.keywords) await this.clearCache();
		return moved || !!patch.keywords;
	}

	/**
	 * Replace files (a pull, a switch), leaving a note while it runs: if the page
	 * is closed half-way, the next `load` puts it right.
	 */
	async #moving<T>(task: () => Promise<T>): Promise<T> {
		await this.updateRecord({ moving: true });
		try {
			const result = await task();
			await this.updateRecord({ moving: false });
			return result;
		} catch (e) {
			// Nor is it left half done if it fails (no room for the files, say).
			await this.#settle().catch(() => undefined);
			throw e;
		}
	}

	/** Every file as its commit has it, but for edits; ones not listed yet are. */
	async #settle(): Promise<{ restored: string[]; edited: string[] }> {
		const result = await this.repo.settle(this.#dirty);
		for (const path of result.edited) this.#dirty.add(path);
		await this.#saveDirty();
		await this.updateRecord({ moving: false });
		return result;
	}

	/**
	 * Start the index afresh, and check the files against the last commit on the
	 * way (see `GitRepo.settle`). Nothing written here is lost: edits that weren't
	 * listed as changes are found again (`edited`). `load` then reads every note.
	 */
	resync(): Promise<{ restored: string[]; edited: string[] }> {
		return this.#exclusive(async () => {
			const result = await this.#settle();
			await this.clearCache();
			await this.#relocate(true);
			return result;
		});
	}

	get dirty(): ReadonlySet<string> {
		return this.#dirty;
	}

	/**
	 * Following another tab that edits this vault: what's uncommitted is read,
	 * never written back (that tab's list is the one that counts).
	 */
	passive = false;

	/** Files that aren't UTF-8: shown, but never written. */
	readonly unreadable = new Set<string>();

	/**
	 * What reads or writes the working tree runs one at a time, so a pull never
	 * replaces a file someone is just saving.
	 */
	#exclusive<T>(task: () => Promise<T>): Promise<T> {
		return exclusive(`repo-${this.record.id}`, task);
	}

	async #saveDirty() {
		if (this.passive) return;
		this.record.dirty = [...this.#dirty];
		await db().vaults.update(this.record.id, { dirty: this.record.dirty });
	}

	/**
	 * Load every org file in the vault — committed content plus uncommitted
	 * edits — reusing cached parses for unchanged blobs.
	 */
	async load(onProgress?: (p: LoadProgress) => void): Promise<VaultFile[]> {
		const keywords = this.record.keywords;
		onProgress?.({ phase: 'Reading notes', ratio: null });
		if (this.record.moving && !this.passive)
			await this.#exclusive(async () => {
				// (Or another tab was still at it, and has finished.)
				if ((await db().vaults.get(this.record.id))?.moving) await this.#settle();
				this.record.moving = false;
			});
		const head = await this.repo.files((p) => inVault(this.record.layout, p));
		const paths = new Set([
			...head.keys(),
			...[...this.#dirty].filter((p) => inVault(this.record.layout, p)),
		]);
		const cached = new Map(
			(await db().files.where('vaultId').equals(this.record.id).toArray()).map((f) => [f.path, f]),
		);
		const out: VaultFile[] = [];
		const fresh: CachedFile[] = [];
		let done = 0;
		for (const path of paths) {
			let source: string | null = null;
			let oid: string;
			if (this.#dirty.has(path)) {
				source = await this.repo.readWorking(path);
				if (source === null) continue;
				oid = await hash(source);
			} else {
				oid = head.get(path)!;
			}
			const hit = cached.get(path);
			if (hit && hit.oid === oid && hit.indexVersion === INDEX_VERSION) {
				out.push({ path, source: hit.source, index: hit.index });
			} else {
				source ??= await this.repo.readBlob(oid);
				const index = scanFile(path, source, keywords);
				out.push({ path, source, index });
				fresh.push({
					key: fileKey(this.record.id, path),
					vaultId: this.record.id,
					path,
					oid,
					source,
					index,
					indexVersion: INDEX_VERSION,
				});
			}
			// Shown with replacement characters: is that how it's written, or not UTF-8?
			this.unreadable.delete(path);
			if (out.at(-1)!.source.includes('\uFFFD')) {
				const bytes = this.#dirty.has(path)
					? await this.repo.readWorkingBytes(path)
					: await this.repo.readBlobBytes(oid);
				if (bytes && decodeText(bytes).unreadable) this.unreadable.add(path);
			}
			done += 1;
			if (done % 200 === 0) {
				onProgress?.({ phase: 'Indexing notes', ratio: done / paths.size });
				await yieldToUi();
			}
		}
		const stale = [...cached.keys()]
			.filter((p) => !paths.has(p))
			.map((p) => fileKey(this.record.id, p));
		await db().transaction('rw', db().files, async () => {
			if (fresh.length) await db().files.bulkPut(fresh);
			if (stale.length) await db().files.bulkDelete(stale);
		});
		return out;
	}

	/** A text file outside the vault's notes (an archive file), or `null`. */
	async readText(path: string): Promise<string | null> {
		const bytes = await this.repo.readWorkingBytes(path);
		if (!bytes) return null;
		const { text, unreadable } = decodeText(bytes);
		if (unreadable) this.unreadable.add(path);
		else this.unreadable.delete(path);
		return text;
	}

	/** A file's bytes (attachments, images), or `null` if it isn't there. */
	readBytes(path: string): Promise<Uint8Array | null> {
		return this.repo.readWorkingBytes(path);
	}

	/** Add or replace a binary file; it shows up on Changes like any edit. */
	writeBytes(path: string, bytes: Uint8Array): Promise<void> {
		return this.#exclusive(async () => {
			this.#dirty.add(path);
			await this.#saveDirty();
			await this.repo.writeBytes(path, bytes);
		});
	}

	/** Autosave: write to the working tree and remember the paths as uncommitted. */
	save(changes: { path: string; source: string | null; file?: VaultFile }[]): Promise<void> {
		return this.#exclusive(async () => {
			// The list first: a tab closed in between then still finds the edit.
			for (const c of changes) this.#dirty.add(c.path);
			await this.#saveDirty();
			await this.repo.write(changes.map((c) => ({ path: c.path, content: c.source })));
			await this.cache(changes);
		});
	}

	async cache(changes: { path: string; source: string | null; file?: VaultFile }[]) {
		const puts: CachedFile[] = [];
		const deletes: string[] = [];
		for (const c of changes) {
			if (c.source === null || !c.file) {
				deletes.push(fileKey(this.record.id, c.path));
				continue;
			}
			puts.push({
				key: fileKey(this.record.id, c.path),
				vaultId: this.record.id,
				path: c.path,
				oid: await hash(c.source),
				source: c.source,
				index: c.file.index,
				indexVersion: INDEX_VERSION,
			});
		}
		if (puts.length) await db().files.bulkPut(puts);
		if (deletes.length) await db().files.bulkDelete(deletes);
	}

	/** Uncommitted changes, compared with HEAD. Paths edited back to their committed text drop out. */
	async status(): Promise<FileStatus[]> {
		return this.#dirty.size ? this.#exclusive(() => this.#status()) : [];
	}

	async #status(): Promise<FileStatus[]> {
		const head = await this.repo.files((p) => this.#dirty.has(p));
		const out: FileStatus[] = [];
		for (const path of [...this.#dirty].sort()) {
			const working = await this.repo.readWorkingBytes(path);
			const committed = head.get(path);
			if (working === null) {
				if (committed) out.push({ path, status: 'deleted' });
				else this.#dirty.delete(path);
			} else if (!committed) out.push({ path, status: 'added' });
			else if ((await hash(working)) !== committed) out.push({ path, status: 'modified' });
			else this.#dirty.delete(path);
		}
		await this.#saveDirty();
		return out;
	}

	/** Committed and working text of a file, for a diff. */
	async diff(path: string): Promise<{
		before: string | null;
		after: string | null;
		binary?: boolean;
		size?: number;
	}> {
		const head = await this.repo.files((p) => p === path);
		if (!isTextPath(path)) {
			// Binary: no line diff, just whether it's there.
			const bytes = await this.repo.readWorkingBytes(path);
			return {
				before: head.has(path) ? '' : null,
				after: bytes ? '' : null,
				binary: true,
				size: bytes?.length ?? 0,
			};
		}
		const before = head.has(path) ? await this.repo.readBlob(head.get(path)!) : null;
		return { before, after: await this.repo.readWorking(path) };
	}

	/** Commit these paths with the person's message. */
	commit(paths: readonly string[], message: string): Promise<string> {
		return this.#exclusive(async () => {
			const oid = await this.repo.commitPaths(paths, message);
			for (const p of paths) this.#dirty.delete(p);
			await this.#saveDirty();
			return oid;
		});
	}

	/** Throw away uncommitted edits to a file. Returns its committed text (or `null` if it was new). */
	discard(path: string): Promise<string | null> {
		return this.#exclusive(async () => {
			await this.repo.discard(path);
			this.#dirty.delete(path);
			await this.#saveDirty();
			return this.repo.readWorking(path);
		});
	}

	aheadBehind() {
		return this.repo.aheadBehind();
	}

	async fetch(onProgress?: (p: LoadProgress) => void) {
		const [counts] = await Promise.all([
			this.repo.fetch((p) =>
				onProgress?.({ phase: p.phase, ratio: p.total ? p.loaded / p.total : null }),
			),
			// Branches made elsewhere can then be switched to.
			this.repo.listRemoteBranches().then(
				(remoteBranches) => this.updateRecord({ remoteBranches }),
				() => undefined,
			),
		]);
		return counts;
	}

	/** Pull, refusing to touch files with uncommitted edits. Changed files come back for the vault. */
	async pull(
		resolutions?: Map<string, Resolution>,
		onProgress?: (p: LoadProgress) => void,
	): Promise<WorkspacePull> {
		// Edits can still be saved while the network is slow; not while files are replaced.
		if (this.repo.hasRemote()) await this.fetch(onProgress);
		return this.#exclusive(() => this.#integrate(resolutions));
	}

	async #integrate(resolutions?: Map<string, Resolution>): Promise<WorkspacePull> {
		const had = (await this.repo.files((p) => inVault(this.record.layout, p))).size > 0;
		const result = await this.#moving(() => this.repo.integrate(this.#dirty, resolutions));
		await this.#touchSync(result.status);
		if (result.status !== 'pulled' && result.status !== 'merged') return result;
		const moved = await this.#relocate(had);
		const head = await this.repo.files((p) => inVault(this.record.layout, p));
		const changes = await Promise.all(
			result.changed
				.filter((p) => inVault(this.record.layout, p))
				.map(async (path) => ({
					path,
					source: head.has(path) ? await this.repo.readBlob(head.get(path)!) : null,
				})),
		);
		return { status: result.status, changes, paths: result.changed, moved };
	}

	async push(onProgress?: (p: LoadProgress) => void): Promise<PushResult> {
		const result = await this.repo.push((p) =>
			onProgress?.({ phase: p.phase, ratio: p.total ? p.loaded / p.total : null }),
		);
		await this.#touchSync(result.status);
		return result;
	}

	async #touchSync(status: string) {
		if (
			status === 'conflict' ||
			status === 'unsupported-conflict' ||
			status === 'blocked' ||
			status === 'no-remote'
		)
			return;
		this.record.lastSync = Date.now();
		await db().vaults.update(this.record.id, { lastSync: this.record.lastSync });
	}

	async branches(): Promise<{ current: string; local: string[]; remote: string[] }> {
		const [current, local, remote] = await Promise.all([
			this.repo.branch(),
			this.repo.branches(),
			// (What git has are only the ones fetched so far.)
			this.record.remoteBranches ?? this.repo.remoteBranches(),
		]);
		return { current, local, remote: remote.filter((b) => !local.includes(b)) };
	}

	/** Switch branches (requires no uncommitted changes). The caller reloads the vault. */
	async switchBranch(name: string): Promise<void> {
		await this.#exclusive(async () => {
			// (Edited back to what was committed is no change.)
			if (this.#dirty.size) await this.#status();
			if (this.#dirty.size)
				throw new Error('Commit or discard your changes before switching branches.');
			const from = await this.repo.branch();
			await this.#moving(() => this.repo.switchBranch(name));
			await this.updateRecord({ branch: name });
			await this.#relocate(true, from);
		});
	}

	async createBranch(name: string): Promise<void> {
		await this.#exclusive(() => this.repo.createBranch(name));
		await this.updateRecord({ branch: name });
	}

	async updateRecord(patch: Partial<VaultRecord>) {
		Object.assign(this.record, patch);
		this.repo.config = {
			url: this.record.url,
			provider: this.record.provider,
			branch: this.record.branch,
			corsProxy: this.record.corsProxy,
			author: this.record.author,
		};
		// Only if it's still there: a vault removed meanwhile stays removed.
		await db().vaults.update(this.record.id, patch);
	}

	/** Drop cached parses, e.g. after the keyword configuration changed. */
	async clearCache(): Promise<void> {
		await db().files.where('vaultId').equals(this.record.id).delete();
	}

	/** Delete the local clone, cache and settings. The remote is untouched. */
	destroy(): Promise<void> {
		return this.#exclusive(() => this.#destroy());
	}

	async #destroy(): Promise<void> {
		await db().files.where('vaultId').equals(this.record.id).delete();
		await db().vaults.delete(this.record.id);
		fsFor(this.record.id, true);
		await new Promise<void>((resolve) => {
			const req = indexedDB.deleteDatabase(`mycelium-repo-${this.record.id}`);
			req.onsuccess = req.onerror = req.onblocked = () => resolve();
		});
	}
}
