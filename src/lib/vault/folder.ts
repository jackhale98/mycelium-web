/// A vault that is a folder on this computer, opened with the File System
/// Access API (Chromium-based desktop browsers). Edits are written straight
/// to the files on disk; there's no git here — commit with your own tools.
///
/// Emacs (or a sync tool) may write the same files, so nothing is written
/// without looking first: what changed there is merged in, and if both changed
/// the same lines, the version found on disk is kept beside the file.

import { INDEX_VERSION, scanFile } from '$lib/org';
import { db, fileKey, requestPersistence, type CachedFile, type VaultRecord } from '$lib/store/db';
import { exclusive } from '$lib/store/lock';
import { mergeText } from '$lib/git/merge';
import { decodeText, encodeText, NotUtf8 } from './files';
import { detectVault, inVault, type VaultLayout } from './layout';
import type { VaultFile } from './vault';
import type { LoadProgress } from '$lib/git/workspace';

type PermissionMode = { mode: 'read' | 'readwrite' };
interface PermissionHandle {
	queryPermission(options: PermissionMode): Promise<PermissionState>;
	requestPermission(options: PermissionMode): Promise<PermissionState>;
}
/** The parts of the File System Observer API used here (not in TypeScript's library yet). */
type ObserverClass = new (
	callback: (records: { type: string; relativePathComponents: string[] | null }[]) => void,
) => {
	observe(handle: FileSystemHandle, options: { recursive: boolean }): Promise<void>;
	disconnect(): void;
};
type DirectoryEntries = AsyncIterable<[string, FileSystemHandle]>;

/** Folders whose contents never belong to the vault. */
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '.hg']);
const ORG_RE = /\.org$/i;

export const foldersSupported = () =>
	typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** Ask the person to pick a folder. Returns `null` if they cancel. */
export async function pickFolder(): Promise<FileSystemDirectoryHandle | null> {
	try {
		const picker = (
			window as unknown as {
				showDirectoryPicker(o: {
					id?: string;
					mode: 'readwrite';
				}): Promise<FileSystemDirectoryHandle>;
			}
		).showDirectoryPicker;
		return await picker({ id: 'mycelium-vault', mode: 'readwrite' });
	} catch (e) {
		if ((e as DOMException)?.name === 'AbortError') return null;
		throw e;
	}
}

/** A file found changed on disk. */
export interface OutsideChange {
	path: string;
	/** What it says now (`null`: deleted). */
	source: string | null;
	/** What the app had for it: only a copy that still says this may simply be replaced. */
	was: string | null;
	/** Both changed the same lines: where the version found on disk was put. */
	copy?: string;
}

/** `2026-12-22-210530`, for the name of a copy. */
const stamp = (d: Date) =>
	new Date(d.getTime() - d.getTimezoneOffset() * 60_000)
		.toISOString()
		.slice(0, 19)
		.replace('T', '-')
		.replace(/:/g, '');

const yieldToUi = () => new Promise((r) => setTimeout(r, 0));

export class FolderWorkspace {
	readonly kind = 'folder';

	/** Each file as last read from or written to disk: what edits here started from. */
	#disk = new Map<string, string>();
	/** Files that aren't UTF-8: shown, but never written. */
	readonly unreadable = new Set<string>();
	/** Told when saving found (and merged, or kept) a change made outside the app. */
	onOutside: ((change: OutsideChange) => void) | null = null;

	private constructor(
		public record: VaultRecord,
		readonly root: FileSystemDirectoryHandle,
	) {}

	/** Saving and looking for changes take turns. */
	#exclusive<T>(task: () => Promise<T>): Promise<T> {
		return exclusive(`folder-${this.record.id}`, task);
	}

	/** Open a saved folder vault. Its handle may need permission again (see `permission`). */
	static async open(record: VaultRecord): Promise<FolderWorkspace> {
		const saved = await db().handles.get(record.id);
		if (!saved)
			throw new Error(
				'This folder is no longer available. Remove the vault and open the folder again.',
			);
		return new FolderWorkspace(record, saved.handle);
	}

	/** Make a new vault from a folder the person picked. */
	static async create(
		record: VaultRecord,
		root: FileSystemDirectoryHandle,
	): Promise<FolderWorkspace> {
		const ws = new FolderWorkspace(record, root);
		const { layout, keywords } = await ws.#look(await ws.#walk());
		record.layout = layout;
		record.keywords = keywords;
		await db().transaction('rw', db().vaults, db().handles, async () => {
			await db().vaults.put(record);
			await db().handles.put({ id: record.id, handle: root });
		});
		void requestPersistence();
		return ws;
	}

	/** What the org files suggest: where the notes are, and the TODO keywords. */
	async #look(files: ReadonlyMap<string, FileSystemFileHandle>) {
		const org: { path: string; source: string }[] = [];
		for (const [path, handle] of files)
			if (ORG_RE.test(path)) {
				const file = await handle.getFile().catch(missing);
				if (file) org.push({ path, source: await file.text() });
			}
		return detectVault(org);
	}

	/**
	 * After the folder's files changed: are the notes still where the layout says?
	 * Another branch checked out there may keep them elsewhere. If none are found,
	 * look where they are; once the old place has notes again, go back to it.
	 * `true` if the layout is another one now: `load` again.
	 */
	relocate(): Promise<boolean> {
		return this.#exclusive(async () => {
			const files = await this.#walk();
			const org = [...files.keys()].filter((p) => ORG_RE.test(p));
			const finds = (l: VaultLayout | undefined) => !!l && org.some((p) => inVault(l, p));
			const { layout, layouts } = this.record;
			if (finds(layouts?.before))
				await this.updateRecord({ layout: layouts!.before!, layouts: {} });
			else if (org.length && !finds(layout))
				await this.updateRecord({
					layout: (await this.#look(files)).layout,
					layouts: { before: layout },
				});
			else return false;
			return true;
		});
	}

	/** Current permission; `prompt` means `requestAccess()` must run from a click. */
	permission(): Promise<PermissionState> {
		return (this.root as unknown as PermissionHandle).queryPermission({ mode: 'readwrite' });
	}

	async requestAccess(): Promise<boolean> {
		return (
			(await (this.root as unknown as PermissionHandle).requestPermission({
				mode: 'readwrite',
			})) === 'granted'
		);
	}

	/** Every file under the folder (skipping hidden and tooling directories). */
	async #walk(): Promise<Map<string, FileSystemFileHandle>> {
		const out = new Map<string, FileSystemFileHandle>();
		const visit = async (dir: FileSystemDirectoryHandle, prefix: string) => {
			for await (const [name, handle] of (
				dir as unknown as { entries(): DirectoryEntries }
			).entries()) {
				if (handle.kind === 'directory') {
					if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
					// (A folder may go while it's being listed.)
					await visit(handle as FileSystemDirectoryHandle, `${prefix}${name}/`).catch(missing);
				} else out.set(`${prefix}${name}`, handle as FileSystemFileHandle);
			}
		};
		await visit(this.root, '');
		return out;
	}

	/** Read and index the folder's org files, reusing cached parses for unchanged files. */
	load(onProgress?: (p: LoadProgress) => void): Promise<VaultFile[]> {
		return this.#exclusive(async () => {
			const files = await this.#read(onProgress);
			this.#disk = new Map(files.map((f) => [f.path, f.source]));
			return files;
		});
	}

	/** What changed on disk since it was last read. Pass on what the vault takes to `accept`. */
	outside(): Promise<OutsideChange[]> {
		return this.#exclusive(async () => {
			const now = new Map((await this.#read()).map((f) => [f.path, f.source]));
			const out: OutsideChange[] = [];
			for (const [path, source] of now) {
				const was = this.#disk.get(path) ?? null;
				if (was !== source) out.push({ path, source, was });
			}
			const gone = [...this.#disk.keys()].filter(
				(path) => !now.has(path) && inVault(this.record.layout, path),
			);
			// Git and most editors replace a file by removing it first: gone only if it
			// still is in a moment.
			if (gone.length) await new Promise((r) => setTimeout(r, 400));
			for (const path of gone)
				if (!(await this.#file(path).catch(() => true)))
					out.push({ path, source: null, was: this.#disk.get(path)! });
			return out;
		});
	}

	/** When each file was last written from here. */
	#wrote = new Map<string, number>();

	/**
	 * Be told when notes in the folder change (where the browser can: Chrome and
	 * Edge 133). Returns how to stop.
	 */
	watch(changed: () => void): () => void {
		const { FileSystemObserver } = globalThis as unknown as { FileSystemObserver?: ObserverClass };
		if (!FileSystemObserver) return () => undefined;
		const observer = new FileSystemObserver((records) => {
			const ours = (path: string) => Date.now() - (this.#wrote.get(path) ?? 0) < 3000;
			// (`unknown`: some changes were missed. `errored`: it's no longer watching.)
			const news = records.some(({ type, relativePathComponents }) => {
				const path = (relativePathComponents ?? []).join('/');
				return type === 'unknown' || (inVault(this.record.layout, path) && !ours(path));
			});
			if (news) changed();
		});
		observer.observe(this.root, { recursive: true }).catch(() => undefined);
		return () => observer.disconnect();
	}

	/** The vault now has what's on disk. (Otherwise, the next save merges it.) */
	accept({ path, source }: OutsideChange) {
		if (source === null) this.#disk.delete(path);
		else this.#disk.set(path, source);
	}

	async #read(onProgress?: (p: LoadProgress) => void): Promise<VaultFile[]> {
		onProgress?.({ phase: 'Reading folder', ratio: null });
		const all = await this.#walk();
		const paths = [...all.keys()].filter((p) => inVault(this.record.layout, p));
		const cached = new Map(
			(await db().files.where('vaultId').equals(this.record.id).toArray()).map((f) => [f.path, f]),
		);
		const out: VaultFile[] = [];
		const fresh: CachedFile[] = [];
		let done = 0;
		for (const path of paths) {
			// Gone since the folder was listed (a checkout running now, say).
			const file = await all.get(path)!.getFile().catch(missing);
			if (!file) continue;
			const oid = `${file.size}:${file.lastModified}`;
			const hit = cached.get(path);
			this.unreadable.delete(path);
			if (hit && hit.oid === oid && hit.indexVersion === INDEX_VERSION) {
				out.push({ path, source: hit.source, index: hit.index });
				// Shown with replacement characters: is that how it's written, or not UTF-8?
				if (hit.source.includes('\uFFFD') && (await decoded(file)).unreadable)
					this.unreadable.add(path);
			} else {
				const { text: source, unreadable } = await decoded(file);
				if (unreadable) this.unreadable.add(path);
				const index = scanFile(path, source, this.record.keywords);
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
			done += 1;
			if (done % 200 === 0) {
				onProgress?.({ phase: 'Indexing notes', ratio: done / paths.length });
				await yieldToUi();
			}
		}
		const keep = new Set(paths);
		const stale = [...cached.keys()]
			.filter((p) => !keep.has(p))
			.map((p) => fileKey(this.record.id, p));
		await db().transaction('rw', db().files, async () => {
			if (fresh.length) await db().files.bulkPut(fresh);
			if (stale.length) await db().files.bulkDelete(stale);
		});
		return out;
	}

	async #dirFor(path: string, create: boolean): Promise<[FileSystemDirectoryHandle, string]> {
		const parts = path.split('/');
		const name = parts.pop()!;
		let dir = this.root;
		for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
		return [dir, name];
	}

	/** A text file outside the vault's notes (an archive file), or `null`. */
	async readText(path: string): Promise<string | null> {
		const file = await this.#file(path);
		if (!file) return null;
		const { text, unreadable } = await decoded(file);
		if (unreadable) this.unreadable.add(path);
		else this.unreadable.delete(path);
		this.#disk.set(path, text);
		return text;
	}

	/** A file on disk, or `null` if it isn't there. One that can't be read (locked, say) throws. */
	async #file(path: string): Promise<File | null> {
		try {
			const [dir, name] = await this.#dirFor(path, false);
			return await (await dir.getFileHandle(name)).getFile();
		} catch (e) {
			return missing(e);
		}
	}

	/** A file's bytes (attachments, images), or `null` if it isn't there. */
	async readBytes(path: string): Promise<Uint8Array | null> {
		const file = await this.#file(path);
		return file && new Uint8Array(await file.arrayBuffer());
	}

	async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
		this.#wrote.set(path, Date.now());
		const [dir, name] = await this.#dirFor(path, true);
		const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
		await writable.write(bytes as unknown as ArrayBuffer);
		await writable.close();
		this.#wrote.set(path, Date.now());
	}

	/** Write files to disk (or delete them, for `null`), merging with changes made there. */
	save(changes: { path: string; source: string | null; file?: VaultFile }[]): Promise<void> {
		return this.#exclusive(async () => {
			for (const c of changes) await this.#save(c);
		});
	}

	async #save(c: { path: string; source: string | null; file?: VaultFile }): Promise<void> {
		const { path, source } = c;
		const file = await this.#file(path);
		const there = file && (await decoded(file));
		const was = this.#disk.get(path);
		// What's there isn't what this edit started from.
		const changed = there && there.text !== was && there.text !== source;
		if (source === null) {
			// Deleted here, edited there: the edit stays.
			if (changed) return this.onOutside?.({ path, source: there.text, was: null });
			if (there) {
				const [dir, name] = await this.#dirFor(path, false);
				await dir.removeEntry(name);
			}
			this.#disk.delete(path);
			return this.cache([c]);
		}
		if (there?.unreadable) throw new NotUtf8(path);
		if (!changed) {
			await this.writeBytes(path, encodeText(source, there?.bom));
			this.#disk.set(path, source);
			return this.cache([c]);
		}
		const merged = mergeText(was ?? '', source, there.text);
		let copy: string | undefined;
		if (!merged.clean) {
			// Not named .org: a second note with the same IDs would confuse org-roam.
			copy = `${path}.changed-${stamp(new Date())}`;
			await this.writeBytes(copy, new Uint8Array(await file!.arrayBuffer()));
		}
		await this.writeBytes(path, encodeText(merged.text, there.bom));
		// If the vault has moved on from `source` meanwhile, its next save merges again from here.
		this.#disk.set(path, source);
		await this.cache([{ path, source: null }]);
		this.onOutside?.({ path, source: merged.text, was: source, ...(copy ? { copy } : {}) });
	}

	async cache(changes: { path: string; source: string | null; file?: VaultFile }[]) {
		for (const c of changes) {
			const key = fileKey(this.record.id, c.path);
			if (c.source === null || !c.file) {
				await db().files.delete(key);
				continue;
			}
			try {
				const [dir, name] = await this.#dirFor(c.path, false);
				const file = await (await dir.getFileHandle(name)).getFile();
				await db().files.put({
					key,
					vaultId: this.record.id,
					path: c.path,
					oid: `${file.size}:${file.lastModified}`,
					source: c.source,
					index: c.file.index,
					indexVersion: INDEX_VERSION,
				});
			} catch {
				await db().files.delete(key);
			}
		}
	}

	async updateRecord(patch: Partial<VaultRecord>) {
		Object.assign(this.record, patch);
		await db().vaults.update(this.record.id, patch);
	}

	/** Start the index afresh: `load` then reads every note from disk again. */
	async resync(): Promise<{ edited: string[] }> {
		await this.clearCache();
		await this.relocate();
		return { edited: [] };
	}

	async clearCache(): Promise<void> {
		await db().files.where('vaultId').equals(this.record.id).delete();
	}

	/** Forget the folder. Nothing on disk is touched. */
	async destroy(): Promise<void> {
		await db().files.where('vaultId').equals(this.record.id).delete();
		await db().vaults.delete(this.record.id);
		await db().handles.delete(this.record.id);
	}
}

/** A file that isn't there is `null`; any other trouble is passed on. */
const missing = (e: unknown): null => {
	if ((e as DOMException)?.name === 'NotFoundError') return null;
	throw e;
};

const decoded = async (file: File) => decodeText(new Uint8Array(await file.arrayBuffer()));
