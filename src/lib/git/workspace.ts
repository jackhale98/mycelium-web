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
import { detectKeywords, detectLayout, inVault } from '$lib/vault/layout';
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
	| { status: 'pulled' | 'merged'; changes: { path: string; source: string | null }[] };

export type { FileConflict, PushResult };

function fsFor(id: string, wipe = false) {
	return new LightningFS(`mycelium-repo-${id}`, wipe ? { wipe: true } : undefined);
}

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
		await ws.repo.clone((p: Progress) =>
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
		const files = await this.repo.files((p) => p.toLowerCase().endsWith('.org'));
		const sample: { path: string; hasId: boolean }[] = [];
		const texts: string[] = [];
		for (const [path, oid] of files) {
			const text = await this.repo.readBlob(oid);
			texts.push(text);
			sample.push({ path, hasId: /^[ \t]*:ID:[ \t]+\S/im.test(text) });
		}
		this.record.layout = detectLayout(sample);
		this.record.keywords = detectKeywords(texts);
		this.record.branch = await this.repo.branch();
		await db().vaults.put(this.record);
		void requestPersistence();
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
		return this.repo.fetch((p) =>
			onProgress?.({ phase: p.phase, ratio: p.total ? p.loaded / p.total : null }),
		);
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
		const result = await this.repo.integrate(this.#dirty, resolutions);
		await this.#touchSync(result.status);
		if (result.status !== 'pulled' && result.status !== 'merged') return result;
		const head = await this.repo.files((p) => inVault(this.record.layout, p));
		const changes = await Promise.all(
			result.changed
				.filter((p) => inVault(this.record.layout, p))
				.map(async (path) => ({
					path,
					source: head.has(path) ? await this.repo.readBlob(head.get(path)!) : null,
				})),
		);
		return { status: result.status, changes };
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
			this.repo.remoteBranches(),
		]);
		return { current, local, remote: remote.filter((b) => !local.includes(b)) };
	}

	/** Switch branches (requires no uncommitted changes). The caller reloads the vault. */
	async switchBranch(name: string): Promise<void> {
		await this.#exclusive(async () => {
			if (this.#dirty.size)
				throw new Error('Commit or discard your changes before switching branches.');
			await this.repo.switchBranch(name);
		});
		await this.updateRecord({ branch: name });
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
