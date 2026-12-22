/// What two-way sync needs from a file service (Dropbox, OneDrive, WebDAV),
/// and the errors every client reports in the same way.

import type { DecodedText } from '$lib/vault/files';

export interface RemoteEntry {
	tag: 'file' | 'folder' | 'deleted';
	/** Absolute in the service, original case: `/Notes/inbox.org`. */
	path: string;
	pathLower: string;
	/** Files only: the version, used to detect concurrent changes. */
	rev?: string;
}

export interface RemoteListing {
	entries: RemoteEntry[];
	cursor: string;
	/**
	 * `entries` is everything under the folder now (not changes since a
	 * cursor), so anything missing from it was deleted.
	 */
	complete?: boolean;
}

/** A downloaded text file (see `decodeText` for `bom` and `unreadable`). */
export interface RemoteText extends DecodedText {
	rev: string;
}

/** One service's files. Paths are absolute: the vault folder plus the file's path in it. */
export interface RemoteFiles {
	/** Every file under `path`, or what changed since `cursor`. */
	listAll(start: { path: string } | { cursor: string }): Promise<RemoteListing>;
	/** A file's text and version. `listed` is the version a listing gave, if any. */
	download(path: string, listed?: string): Promise<RemoteText>;
	/**
	 * Write a file. With `rev`, only if the service still has that version
	 * (else `RemoteConflict`); without, only if the file doesn't exist yet.
	 * `bom` starts it with a byte order mark, as it had before.
	 */
	upload(path: string, text: string, rev: string | null, bom?: boolean): Promise<{ rev: string }>;
	/** Delete a file; with `rev`, only if it's still that version. Missing files are fine. */
	delete(path: string, rev: string | null): Promise<void>;
}

/**
 * Binary files (attachments, images). They aren't merged or kept offline as
 * a whole: they're fetched when shown (and cached) and uploaded when added.
 */
export interface RemoteBlobs {
	downloadBytes(path: string): Promise<Uint8Array>;
	/** Create a file; `RemoteConflict` if one is already there. */
	uploadBytes(path: string, bytes: Uint8Array): Promise<void>;
}

/** A folder for the folder picker. */
export interface RemoteFolder {
	name: string;
	path: string;
}

export interface RemoteBrowser {
	/** Subfolders of `path` (`''`: the top), and how many org files are directly in it. */
	browse(path: string): Promise<{ folders: RemoteFolder[]; orgFiles: number }>;
}

/** An upload or delete found the file changed since the version it was based on. */
export class RemoteConflict extends Error {
	constructor(readonly path: string) {
		super(`${path} changed elsewhere`);
	}
}

/** The file (or folder) isn't there. */
export class RemoteNotFound extends Error {
	constructor(readonly path: string) {
		super(`${path} not found`);
	}
}

/** The change cursor is too old: list everything again. */
export class CursorExpired extends Error {
	constructor() {
		super('Change cursor expired');
	}
}

/** Signed out, or the sign-in or password was refused. */
export class RemoteAuthError extends Error {}

/** Any other failure, with the HTTP status. */
export class RemoteError extends Error {
	constructor(
		readonly status: number,
		readonly summary: string,
		service = 'The server',
		/** How long the service asked us to wait before trying again, in milliseconds. */
		readonly retryAfter?: number | undefined,
	) {
		super(`${service}: ${summary || `HTTP ${status}`}`);
	}

	/** Too many requests, or the service is down: trying other files now won't help. */
	get busy(): boolean {
		return [429, 502, 503, 504].includes(this.status);
	}
}

/** The `Retry-After` header (seconds or a date) in milliseconds, if it's there and readable. */
export function retryAfter(headers: Headers, now = Date.now()): number | undefined {
	const value = headers.get('Retry-After');
	if (!value) return undefined;
	const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
	return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/**
 * Run `task` over `items`, a few at a time. After a failure nothing new is
 * started, and it's thrown once the tasks already running have finished.
 */
export async function pool<T>(items: T[], size: number, task: (item: T) => Promise<void>) {
	let next = 0;
	const failures: unknown[] = [];
	await Promise.all(
		Array.from({ length: Math.min(size, items.length) }, async () => {
			while (next < items.length && !failures.length)
				try {
					await task(items[next++]!);
				} catch (e) {
					failures.push(e);
				}
		}),
	);
	if (failures.length) throw failures[0];
}

/** Org files and their archives (`x.org_archive`), outside hidden folders (`.git`, `.trash`…). */
export const syncable = (path: string) =>
	/\.org(?:_archive)?$/i.test(path) && !path.split('/').some((part) => part.startsWith('.'));
