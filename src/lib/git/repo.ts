/// A notes repository checked out in browser storage, driven by isomorphic-git.
///
/// The surface is deliberately small today — clone, commit on save, sync —
/// but it is shaped around ordinary git concepts (refs, commits, history,
/// merge bases) so branches, merges and history views can be added without
/// changing how notes are stored.

import git, {
	Errors,
	STAGE,
	TREE,
	WORKDIR,
	type HttpClient,
	type PromiseFsClient,
	type ReadCommitResult,
	type TreeEntry,
} from 'isomorphic-git';
import { decodeText, encodeText, isTextPath, NotUtf8 } from '$lib/vault/files';
import { applyResolution, mergeText, type MergeHunk, type Resolution } from './merge';
import { PROVIDERS, type Credentials, type ProviderId } from './providers';

export interface Author {
	name: string;
	email: string;
}

export interface RepoConfig {
	/** Remote clone URL, or `null` for a local-only repository. */
	url: string | null;
	provider: ProviderId;
	/** Branch to work on; `null` uses the remote's default branch. */
	branch: string | null;
	/** Prefix for git's HTTP requests (see the worker), or `null` for direct. */
	corsProxy: string | null;
	author: Author;
}

export interface Progress {
	phase: string;
	loaded: number;
	total?: number | undefined;
}

export interface FileConflict {
	path: string;
	base: string;
	ours: string;
	theirs: string;
	hunks: MergeHunk[];
	/** Not a text file: one side has to be taken whole. `ours` and `theirs` are blob ids. */
	binary?: true;
	/**
	 * Deleted on this side and changed on the other: keep the file or not.
	 * `ours` and `theirs` are blob ids (empty where it's gone), and `kept` is
	 * the changed version's text, if it's text.
	 */
	gone?: 'ours' | 'theirs';
	kept?: string;
}

export type PullResult =
	| { status: 'up-to-date' }
	| { status: 'no-remote' }
	| { status: 'pulled'; changed: string[] }
	| { status: 'merged'; changed: string[] }
	/** The remote changed files that have uncommitted edits here. */
	| { status: 'blocked'; paths: string[] }
	| { status: 'conflict'; conflicts: FileConflict[] }
	| { status: 'unsupported-conflict'; paths: string[] };

export type PushResult =
	{ status: 'up-to-date' } | { status: 'no-remote' } | { status: 'pushed'; commits: number };

export interface FileChange {
	path: string;
	/** New content, or `null` to delete the file. */
	content: string | null;
}

export interface CommitSummary {
	oid: string;
	message: string;
	author: Author & { timestamp: number };
	parents: string[];
}

const REMOTE = 'origin';

export class GitRepo {
	/** Shared object cache: makes repeated reads from packfiles fast. */
	#cache = {};

	constructor(
		readonly fs: PromiseFsClient,
		readonly http: HttpClient,
		readonly dir: string,
		public config: RepoConfig,
		private credentials: () => Credentials | null,
	) {}

	#auth() {
		const creds = this.credentials();
		const provider = PROVIDERS[this.config.provider];
		return {
			onAuth: () => (creds ? provider.auth(creds) : { cancel: true }),
			onAuthFailure: (_url: string, failed: { username?: string | undefined }) =>
				(creds && provider.retryAuth?.(creds, failed)) || { cancel: true },
		};
	}

	#net() {
		return {
			fs: this.fs,
			http: this.http,
			dir: this.dir,
			cache: this.#cache,
			...(this.config.corsProxy ? { corsProxy: this.config.corsProxy } : {}),
			...this.#auth(),
		};
	}

	#local() {
		return { fs: this.fs, dir: this.dir, cache: this.#cache };
	}

	/**
	 * Make writes durable. Browser filesystems (LightningFS) persist their file
	 * table lazily; without this a tab closed right after a commit can lose it.
	 */
	async flush(): Promise<void> {
		const promises = this.fs.promises as { flush?: () => Promise<void> };
		await promises.flush?.();
	}

	async branch(): Promise<string> {
		return (
			(await git.currentBranch({ ...this.#local(), fullname: false })) ??
			this.config.branch ??
			'main'
		);
	}

	/**
	 * Clone the repository. Full history is kept so it can be browsed later.
	 * An empty remote (no commits yet) becomes an empty local repository on
	 * the requested branch (or `main`), ready for a first commit and push.
	 * Returns the remote's branches.
	 */
	async clone(onProgress?: (p: Progress) => void): Promise<string[]> {
		if (!this.config.url) throw new Error('This vault has no remote to clone from');
		onProgress?.({ phase: 'Contacting the git host', loaded: 0, total: 0 });
		const { heads, target } = await this.#remoteHeads(this.config.url);
		if (heads.length === 0) {
			const branch = this.config.branch ?? 'main';
			await git.init({ ...this.#local(), defaultBranch: branch });
			await git.addRemote({ ...this.#local(), remote: REMOTE, url: this.config.url });
			await git.setConfig({ ...this.#local(), path: `branch.${branch}.remote`, value: REMOTE });
			await git.setConfig({
				...this.#local(),
				path: `branch.${branch}.merge`,
				value: `refs/heads/${branch}`,
			});
			this.config.branch = branch;
			await this.flush();
			return heads;
		}
		if (this.config.branch && !heads.includes(this.config.branch)) {
			throw new Error(
				`The branch “${this.config.branch}” isn't in this repository. It has: ${heads.slice(0, 8).join(', ')}${heads.length > 8 ? '…' : ''}.`,
			);
		}
		// The remote's default branch, from HEAD's symref (falls back to the only/first branch).
		const branch =
			this.config.branch ??
			(target?.startsWith('refs/heads/') ? target.slice('refs/heads/'.length) : null) ??
			(heads.includes('main') ? 'main' : heads.includes('master') ? 'master' : heads[0]!);
		await git.clone({
			...this.#net(),
			url: this.config.url,
			ref: branch,
			singleBranch: true,
			noTags: true,
			onProgress: (e) => onProgress?.({ phase: e.phase, loaded: e.loaded, total: e.total }),
		});
		this.config.branch = await this.branch();
		await this.flush();
		return heads;
	}

	/** The remote's branches, and what its HEAD points at. */
	async #remoteHeads(url: string): Promise<{ heads: string[]; target: string | undefined }> {
		const { refs = [] } = await git.getRemoteInfo2({
			http: this.http,
			url,
			...(this.config.corsProxy ? { corsProxy: this.config.corsProxy } : {}),
			...this.#auth(),
			protocolVersion: 1,
		});
		return {
			heads: refs
				.filter((r) => r.ref.startsWith('refs/heads/'))
				.map((r) => r.ref.slice('refs/heads/'.length)),
			target: refs.find((r) => r.ref === 'HEAD')?.target,
		};
	}

	/** The branches the remote has now. Only their names are fetched. */
	async listRemoteBranches(): Promise<string[]> {
		return this.config.url ? (await this.#remoteHeads(this.config.url)).heads : [];
	}

	/** Start a local-only repository with an initial commit of `files`. */
	async init(files: FileChange[], message: string): Promise<void> {
		await git.init({ ...this.#local(), defaultBranch: this.config.branch ?? 'main' });
		await this.commit(files, message);
		this.config.branch = await this.branch();
	}

	async isCloned(): Promise<boolean> {
		try {
			await git.resolveRef({ ...this.#local(), ref: 'HEAD' });
			return true;
		} catch {
			return false;
		}
	}

	async head(): Promise<string> {
		return git.resolveRef({ ...this.#local(), ref: 'HEAD' });
	}

	/** Paths and blob ids of every file under HEAD matching `filter`. */
	async files(filter: (path: string) => boolean, ref = 'HEAD'): Promise<Map<string, string>> {
		const out = new Map<string, string>();
		// No commits yet (a new, empty repository): nothing is committed.
		if (ref === 'HEAD' && !(await this.head().catch(() => null))) return out;
		await git.walk({
			...this.#local(),
			trees: [TREE({ ref })],
			map: async (path, [entry]) => {
				if (!entry) return null;
				const type = await entry.type();
				if (type === 'blob' && filter(path)) out.set(path, await entry.oid());
				return true;
			},
		});
		return out;
	}

	async readBlobBytes(oid: string): Promise<Uint8Array> {
		return (await git.readBlob({ ...this.#local(), oid })).blob;
	}

	async readBlob(oid: string): Promise<string> {
		return decodeText(await this.readBlobBytes(oid)).text;
	}

	async readFile(path: string): Promise<string> {
		return (await this.fs.promises.readFile(`${this.dir}/${path}`, { encoding: 'utf8' })) as string;
	}

	/**
	 * Write files into the working tree (autosave). Nothing is staged or committed.
	 * A byte order mark stays; a file that isn't UTF-8 isn't touched (`NotUtf8`).
	 */
	async write(changes: FileChange[]): Promise<void> {
		for (const change of changes) {
			const full = `${this.dir}/${change.path}`;
			if (change.content === null) {
				await this.fs.promises.unlink(full).catch(() => undefined);
			} else {
				const bytes = await this.readWorkingBytes(change.path);
				const now = bytes && decodeText(bytes);
				if (now?.unreadable) throw new NotUtf8(change.path);
				await mkdirp(this.fs, full.slice(0, full.lastIndexOf('/')));
				await this.fs.promises.writeFile(full, encodeText(change.content, now?.bom));
			}
		}
		await this.flush();
	}

	/** The working-tree bytes of a file, or `null` if it does not exist. */
	async readWorkingBytes(path: string): Promise<Uint8Array | null> {
		try {
			return (await this.fs.promises.readFile(`${this.dir}/${path}`)) as Uint8Array;
		} catch {
			return null;
		}
	}

	/** Write a binary file (an attachment) into the working tree. */
	async writeBytes(path: string, bytes: Uint8Array): Promise<void> {
		const full = `${this.dir}/${path}`;
		await mkdirp(this.fs, full.slice(0, full.lastIndexOf('/')));
		await this.fs.promises.writeFile(full, bytes);
		await this.flush();
	}

	/** The working-tree text of a file, or `null` if it does not exist. */
	async readWorking(path: string): Promise<string | null> {
		const bytes = await this.readWorkingBytes(path);
		return bytes && decodeText(bytes).text;
	}

	/** Stage exactly these paths (additions, edits and deletions) and commit them. */
	async commitPaths(paths: readonly string[], message: string): Promise<string> {
		await this.#resetIndex();
		for (const path of paths) {
			if ((await this.readWorkingBytes(path)) === null)
				await git.remove({ ...this.#local(), filepath: path });
			else await git.add({ ...this.#local(), filepath: path });
		}
		const oid = await git.commit({ ...this.#local(), message, author: this.#author() });
		await this.flush();
		return oid;
	}

	/**
	 * Make the index say what HEAD does. They part when a pull or switch was cut
	 * short (a phone closing the page): HEAD moves first, and a commit made from
	 * the index as it was would quietly undo what had been pulled.
	 */
	async #resetIndex(): Promise<void> {
		if (!(await this.head().catch(() => null))) return;
		const off: string[] = [];
		await git.walk({
			...this.#local(),
			trees: [TREE({ ref: 'HEAD' }), STAGE()],
			map: async (path, [head, stage]) => {
				if (path === '.') return true;
				const [a, b] = await Promise.all([head?.type(), stage?.type()]);
				if (a === 'tree' || b === 'tree') return true;
				if ((await head?.oid()) !== (await stage?.oid())) off.push(path);
				return true;
			},
		});
		for (const filepath of off) await git.resetIndex({ ...this.#local(), filepath, ref: 'HEAD' });
	}

	/**
	 * Finish a pull or switch that was cut short: files that still have an older
	 * committed text (or are missing) get HEAD's. Text that was never committed
	 * is someone's edit: it's left as it is, and returned. `dirty` lists the edits
	 * already known about.
	 */
	async settle(
		dirty: ReadonlySet<string> = new Set(),
	): Promise<{ restored: string[]; edited: string[] }> {
		const head = await this.files(() => true);
		const there = new Set<string>();
		await git.walk({
			...this.#local(),
			trees: [WORKDIR()],
			map: async (path, [entry]) => {
				if (path === '.git') return null;
				if ((await entry?.type()) === 'blob') there.add(path);
				return true;
			},
		});
		const restored: string[] = [];
		const edited: string[] = [];
		for (const path of new Set([...head.keys(), ...there])) {
			if (dirty.has(path)) continue;
			const bytes = there.has(path) ? await this.readWorkingBytes(path) : null;
			const oid = bytes && (await git.hashBlob({ object: bytes })).oid;
			if (oid === (head.get(path) ?? null)) continue;
			const committed = !oid || (await this.readBlobBytes(oid).then(Boolean, () => false));
			if (!committed) edited.push(path);
			// (One HEAD doesn't have is left over from another branch, and does no harm.)
			else if (head.has(path)) restored.push(path);
		}
		await this.#resetIndex();
		await this.#checkout(await this.branch(), restored);
		await this.flush();
		return { restored, edited };
	}

	/** Write files and commit them in one step. Returns the new commit id. */
	async commit(changes: FileChange[], message: string): Promise<string> {
		await this.write(changes);
		return this.commitPaths(
			changes.map((c) => c.path),
			message,
		);
	}

	/** Throw away working-tree changes to a file: restore it from HEAD, or delete it if new. */
	async discard(path: string): Promise<void> {
		const head = await this.files((p) => p === path);
		if (head.has(path)) {
			await this.writeBytes(path, await this.readBlobBytes(head.get(path)!));
		} else {
			await this.write([{ path, content: null }]);
		}
	}

	#author() {
		return { name: this.config.author.name, email: this.config.author.email };
	}

	hasRemote(): boolean {
		return !!this.config.url;
	}

	async #remoteHead(branch: string): Promise<string | null> {
		try {
			return await git.resolveRef({ ...this.#local(), ref: `refs/remotes/${REMOTE}/${branch}` });
		} catch {
			return null;
		}
	}

	/** Commits on the current branch that the remote does not have yet. */
	async unpushed(): Promise<number> {
		return (await this.aheadBehind()).ahead;
	}

	/** Commits only here (`ahead`) and only on the last-fetched remote (`behind`). */
	async aheadBehind(): Promise<{ ahead: number; behind: number }> {
		const branch = await this.branch();
		const remote = await this.#remoteHead(branch);
		const local = await this.head().catch(() => null);
		if (!local) return { ahead: 0, behind: 0 };
		if (!remote) return { ahead: this.hasRemote() ? (await this.log(500)).length : 0, behind: 0 };
		if (remote === local) return { ahead: 0, behind: 0 };
		const ids = async (ref: string) =>
			new Set((await git.log({ ...this.#local(), ref, depth: 500 })).map((c) => c.oid));
		const [mine, theirs] = await Promise.all([ids(local), ids(remote)]);
		let ahead = 0;
		let behind = 0;
		for (const id of mine) if (!theirs.has(id)) ahead += 1;
		for (const id of theirs) if (!mine.has(id)) behind += 1;
		return { ahead, behind };
	}

	/** Recent history, newest first. `path` limits it to one file. */
	async log(depth = 50, path?: string): Promise<CommitSummary[]> {
		let entries: ReadCommitResult[];
		try {
			entries = await git.log({ ...this.#local(), depth, ...(path ? { filepath: path } : {}) });
		} catch (e) {
			if (e instanceof Errors.NotFoundError) return [];
			throw e;
		}
		return entries.map((e) => ({
			oid: e.oid,
			message: e.commit.message.trim(),
			author: {
				name: e.commit.author.name,
				email: e.commit.author.email,
				timestamp: e.commit.author.timestamp,
			},
			parents: e.commit.parent,
		}));
	}

	/** Local branches. */
	async branches(): Promise<string[]> {
		return git.listBranches(this.#local());
	}

	/** Branches on the remote, as of the last fetch. */
	async remoteBranches(): Promise<string[]> {
		return (await git.listBranches({ ...this.#local(), remote: REMOTE })).filter(
			(b) => b !== 'HEAD',
		);
	}

	/** Create a branch at HEAD and switch to it. The working tree is unchanged. */
	async createBranch(name: string): Promise<void> {
		await git.branch({ ...this.#local(), ref: name, checkout: true });
		this.config.branch = name;
		await this.flush();
	}

	/**
	 * Switch branches. Callers must commit or discard changes first; a remote
	 * branch without a local one is fetched and tracked.
	 */
	async switchBranch(name: string): Promise<string[]> {
		const before = await this.head();
		const local = await this.branches();
		if (!local.includes(name) && this.hasRemote()) {
			await git.fetch({
				...this.#net(),
				remote: REMOTE,
				ref: name,
				singleBranch: true,
				tags: false,
			});
		}
		await git.checkout({ ...this.#local(), ref: name, remote: REMOTE, force: true });
		this.config.branch = name;
		await this.flush();
		return this.changedPaths(before, await this.head());
	}

	/** Download remote changes without touching the working tree. */
	async fetch(onProgress?: (p: Progress) => void): Promise<{ ahead: number; behind: number }> {
		if (!this.hasRemote()) return { ahead: 0, behind: 0 };
		const branch = await this.branch();
		try {
			await git.fetch({
				...this.#net(),
				remote: REMOTE,
				ref: branch,
				singleBranch: true,
				tags: false,
				onProgress: (e) => onProgress?.({ phase: e.phase, loaded: e.loaded, total: e.total }),
			});
		} catch (e) {
			// The branch isn't on the remote yet (e.g. a new, empty repository): nothing to fetch.
			if (!(e instanceof Errors.NotFoundError)) throw e;
		}
		await this.flush();
		return this.aheadBehind();
	}

	/**
	 * Fetch and integrate the remote branch: fast-forward, or a local merge
	 * commit using the org-aware three-way merge. Never overwrites uncommitted
	 * work: if the remote changed a file listed in `dirty`, nothing happens and
	 * those paths come back as `blocked`. Conflicts come back per file; call
	 * again with `resolutions` (path → what was chosen) to complete the merge.
	 */
	async pull(
		dirty: ReadonlySet<string> = new Set(),
		resolutions?: Map<string, Resolution>,
		onProgress?: (p: Progress) => void,
	): Promise<PullResult> {
		if (!this.hasRemote()) return { status: 'no-remote' };
		await this.fetch(onProgress);
		return this.integrate(dirty, resolutions);
	}

	/**
	 * The second half of `pull`, without the network: bring in the remote branch
	 * as last fetched. Nothing may write to the working tree or commit meanwhile.
	 */
	async integrate(
		dirty: ReadonlySet<string> = new Set(),
		resolutions?: Map<string, Resolution>,
	): Promise<PullResult> {
		if (!this.hasRemote()) return { status: 'no-remote' };
		try {
			const branch = await this.branch();
			const remoteRef = `refs/remotes/${REMOTE}/${branch}`;
			const local = await this.head().catch(() => null);
			const remote = await this.#remoteHead(branch);
			if (remote === null || local === remote) return { status: 'up-to-date' };
			if (local === null) {
				// Nothing committed here yet: take the remote branch as it is.
				const incoming = [...(await this.files(() => true, remote)).keys()];
				const blocked = incoming.filter((p) => dirty.has(p));
				if (blocked.length) return { status: 'blocked', paths: blocked };
				await git.writeRef({
					...this.#local(),
					ref: `refs/heads/${branch}`,
					value: remote,
					force: true,
				});
				await this.#checkout(branch, incoming);
				return { status: 'pulled', changed: incoming };
			}
			const bases = await git.findMergeBase({ ...this.#local(), oids: [local, remote] });
			const base = bases[0] as string | undefined;
			if (base === remote) return { status: 'up-to-date' };
			if (!base || bases.length > 1)
				throw new Error(
					base
						? 'These branches were merged in both directions before. Merge them with another git client, then pull.'
						: 'The remote branch has nothing in common with this one. Merge them with another git client.',
				);

			const incoming = await this.changedPaths(base, remote);
			const blocked = incoming.filter((p) => dirty.has(p));
			if (blocked.length) return { status: 'blocked', paths: blocked };

			if (base === local) {
				await git.merge({
					...this.#local(),
					ours: branch,
					theirs: remoteRef,
					fastForwardOnly: true,
					author: this.#author(),
				});
				await this.#checkout(branch, incoming);
				return { status: 'pulled', changed: incoming };
			}

			const conflicts: FileConflict[] = [];
			const unsupported: string[] = [];
			const treeOf = async (oid: string) =>
				(await git.readCommit({ ...this.#local(), oid })).commit.tree;
			const [b, o, t] = await Promise.all([base, local, remote].map(treeOf));
			const tree = await this.#mergeTree('', [b!, o!, t!], {
				resolutions,
				conflicts,
				unsupported,
			});
			if (unsupported.length) return { status: 'unsupported-conflict', paths: unsupported };
			if (conflicts.length) return { status: 'conflict', conflicts };
			const merge = await git.commit({
				...this.#local(),
				message: `Merge ${REMOTE}/${branch}`,
				author: this.#author(),
				tree: tree ?? (await git.writeTree({ ...this.#local(), tree: [] })),
				parent: [local, remote],
				noUpdateBranch: true,
			});
			// The commit is stored before the branch points at it.
			await this.flush();
			await git.writeRef({
				...this.#local(),
				ref: `refs/heads/${branch}`,
				value: merge,
				force: true,
			});
			const changed = await this.changedPaths(local, await this.head());
			await this.#checkout(branch, changed);
			return { status: 'merged', changed };
		} finally {
			await this.flush();
		}
	}

	async #checkout(branch: string, paths: string[]) {
		if (paths.length === 0) return;
		await git.checkout({ ...this.#local(), ref: branch, filepaths: paths, force: true });
	}

	/** Push local commits. A rejected push (remote moved on) means: pull first. */
	async push(onProgress?: (p: Progress) => void): Promise<PushResult> {
		if (!this.hasRemote()) return { status: 'no-remote' };
		const branch = await this.branch();
		const { ahead } = await this.aheadBehind();
		if (ahead === 0 && (await this.#remoteHead(branch)) !== null) return { status: 'up-to-date' };
		try {
			const result = await git.push({
				...this.#net(),
				remote: REMOTE,
				ref: branch,
				onProgress: (e) => onProgress?.({ phase: e.phase, loaded: e.loaded, total: e.total }),
			});
			if (!result.ok) throw new Error(result.error ?? 'Push was rejected');
			return { status: 'pushed', commits: ahead };
		} finally {
			await this.flush();
		}
	}

	/** Pull then push: the one-button path. */
	async sync(
		resolutions?: Map<string, Resolution>,
		onProgress?: (p: Progress) => void,
	): Promise<PullResult | PushResult> {
		const pulled = await this.pull(new Set(), resolutions, onProgress);
		if (pulled.status !== 'up-to-date' && pulled.status !== 'pulled' && pulled.status !== 'merged')
			return pulled;
		const pushed = await this.push(onProgress);
		return pulled.status === 'up-to-date' ? pushed : pulled;
	}

	/**
	 * Merge three versions of a folder (tree ids: base, ours, theirs). Returns the
	 * new tree's id, or `null` if nothing is left in it. What can't be merged is
	 * added to `out`, and the result is then not to be used.
	 */
	async #mergeTree(
		dir: string,
		trees: [string | null, string | null, string | null],
		out: {
			resolutions: Map<string, Resolution> | undefined;
			conflicts: FileConflict[];
			unsupported: string[];
		},
	): Promise<string | null> {
		const [base, ours, theirs] = await Promise.all(
			trees.map(async (oid) => {
				const { tree } = oid ? await git.readTree({ ...this.#local(), oid }) : { tree: [] };
				return new Map(tree.map((e) => [e.path, e]));
			}),
		);
		const same = (a?: TreeEntry, b?: TreeEntry) => a?.oid === b?.oid && a?.mode === b?.mode;
		const merged: TreeEntry[] = [];
		for (const name of new Set([...ours!.keys(), ...theirs!.keys()])) {
			const [b, o, t] = [base!.get(name), ours!.get(name), theirs!.get(name)];
			const path = `${dir}${name}`;
			if (same(o, t) || same(b, t)) {
				if (o) merged.push(o);
			} else if (same(b, o)) {
				if (t) merged.push(t);
			} else if ([o, t].every((e) => !e || e.type === 'tree')) {
				const ids = [b?.type === 'tree' ? b : undefined, o, t].map((e) => e?.oid ?? null);
				const oid = await this.#mergeTree(`${path}/`, ids as typeof trees, out);
				if (oid) merged.push({ ...(o ?? t)!, oid });
			} else if (o?.type === 'blob' && t?.type === 'blob') {
				const oid = await this.#mergeFile(
					path,
					[b?.type === 'blob' ? b.oid : null, o.oid, t.oid],
					out,
				);
				if (oid) merged.push({ ...(b?.mode === o.mode ? t : o), oid });
			}
			// Deleted on one side and changed on the other.
			else if (!(o && t) && (o ?? t)!.type === 'blob' && b?.type === 'blob') {
				const [ours, theirs] = [o?.oid ?? '', t?.oid ?? ''];
				const choice = out.resolutions?.get(path);
				if (choice && 'pick' in choice && choice.ours === ours && choice.theirs === theirs) {
					const kept = choice.pick === 'ours' ? o : t;
					if (kept) merged.push(kept);
					continue;
				}
				const [was, now] = await Promise.all(
					[b.oid, ours || theirs].map(async (oid) => decodeText(await this.readBlobBytes(oid))),
				);
				const isText = isTextPath(path) && !was!.unreadable && !now!.unreadable;
				out.conflicts.push({
					path,
					base: isText ? was!.text : '',
					ours,
					theirs,
					hunks: [],
					gone: o ? 'theirs' : 'ours',
					...(isText ? { kept: now!.text } : { binary: true }),
				});
			}
			// A file against a folder.
			else out.unsupported.push(path);
		}
		if (!merged.length) return null;
		return git.writeTree({ ...this.#local(), tree: merged });
	}

	/** Merge one file changed on both sides. Returns its new blob id, or `null` for a conflict. */
	async #mergeFile(
		path: string,
		[base, ours, theirs]: [string | null, string, string],
		out: { resolutions: Map<string, Resolution> | undefined; conflicts: FileConflict[] },
	): Promise<string | null> {
		if (ours === theirs || base === theirs) return ours;
		if (base === ours) return theirs;
		const choice = out.resolutions?.get(path);
		const [b, o, t] = await Promise.all(
			[base, ours, theirs].map(async (oid) => (oid ? this.readBlobBytes(oid) : new Uint8Array())),
		);
		const [bt, ot, tt] = [decodeText(b!), decodeText(o!), decodeText(t!)];
		if (!isTextPath(path) || bt.unreadable || ot.unreadable || tt.unreadable) {
			if (choice && 'pick' in choice && choice.ours === ours && choice.theirs === theirs)
				return choice.pick === 'ours' ? ours : theirs;
			out.conflicts.push({ path, base: '', ours, theirs, hunks: [], binary: true });
			return null;
		}
		const merged = mergeText(bt.text, ot.text, tt.text);
		const text = merged.clean ? merged.text : applyResolution(choice, ot.text, tt.text);
		if (text === null) {
			out.conflicts.push({
				path,
				base: bt.text,
				ours: ot.text,
				theirs: tt.text,
				hunks: merged.hunks,
			});
			return null;
		}
		const blob = encodeText(text, bt.bom === ot.bom ? tt.bom : ot.bom);
		return git.writeBlob({ ...this.#local(), blob });
	}

	/** Paths whose content differs between two commits. */
	async changedPaths(from: string, to: string): Promise<string[]> {
		const changed: string[] = [];
		await git.walk({
			...this.#local(),
			trees: [TREE({ ref: from }), TREE({ ref: to })],
			map: async (path, [a, b]) => {
				if (path === '.') return true;
				const [ta, tb] = await Promise.all([a?.type(), b?.type()]);
				if (ta === 'tree' || tb === 'tree') return true;
				const [oa, ob] = await Promise.all([a?.oid(), b?.oid()]);
				if (oa !== ob) changed.push(path);
				return true;
			},
		});
		return changed;
	}
}

async function mkdirp(fs: PromiseFsClient, dir: string) {
	const parts = dir.split('/').filter(Boolean);
	let current = '';
	for (const part of parts) {
		current += `/${part}`;
		try {
			await fs.promises.mkdir(current);
		} catch (e) {
			if ((e as { code?: string }).code !== 'EEXIST') throw e;
		}
	}
}
