/// An in-memory view of an indexed vault: node lookup, backlinks, tags and
/// agenda entries. Built from `FileIndex` records, so the same structure backs
/// the bundled demo and (later) a git checkout indexed in IndexedDB.

import {
	agendaSkips,
	indexFile,
	type FileIndex,
	type HeadlineEntry,
	type KeywordConfig,
	type RoamLink,
	type RoamNode,
} from '$lib/org';
import { DEFAULT_KEYWORD_CONFIG } from '$lib/org/types';

export interface VaultFile {
	path: string;
	source: string;
	index: FileIndex;
}

export interface Backlink extends RoamLink {
	/** The node the link sits in. */
	from: RoamNode;
}

export interface AgendaItem extends HeadlineEntry {
	file: string;
	/** The node to open for this item (its own, or the innermost containing one). */
	node: RoamNode | null;
}

export interface VaultCheck {
	notes: number;
	/** `id:` links between them (what backlinks and the graph are made of). */
	links: number;
	/** Notes and headings that have the same id: a link to it opens only the first. */
	duplicates: RoamNode[][];
	/** `id:` links to something that isn't in the vault. */
	broken: Backlink[];
}

export class Vault {
	readonly files = new Map<string, VaultFile>();
	readonly nodes = new Map<string, RoamNode>();
	readonly backlinks = new Map<string, Backlink[]>();
	readonly tags = new Map<string, Set<string>>();
	/** Lower-cased titles and aliases → node id, for `roam:` links and lookups. */
	readonly titles = new Map<string, string>();
	/** Every link by its destination (path without type), for reference backlinks. */
	private readonly byDest = new Map<string, Backlink[]>();
	/** Node ids defined in more than one place: org-roam would reject these. */
	readonly duplicates = new Set<string>();

	constructor(readonly keywords: KeywordConfig = DEFAULT_KEYWORD_CONFIG) {}

	/** Build from already-indexed files (e.g. the IndexedDB cache) without re-parsing. */
	static fromIndexed(
		files: Iterable<VaultFile>,
		keywords: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	): Vault {
		const vault = new Vault(keywords);
		for (const file of files) vault.files.set(file.path, file);
		vault.sort();
		vault.rebuild();
		return vault;
	}

	static fromSources(
		sources: Record<string, string>,
		keywords: KeywordConfig = DEFAULT_KEYWORD_CONFIG,
	): Vault {
		const vault = new Vault(keywords);
		for (const [path, source] of Object.entries(sources))
			vault.files.set(path, { path, source, index: indexFile(path, source, keywords) });
		vault.sort();
		vault.rebuild();
		return vault;
	}

	/** Replace one file and recompute derived maps. Returns the new file record. */
	update(path: string, source: string): VaultFile {
		return this.apply([{ path, source }])[0]!;
	}

	/** Apply several additions, updates and removals with one rebuild. */
	apply(changes: { path: string; source: string | null }[]): VaultFile[] {
		const updated: VaultFile[] = [];
		const known = this.files.size;
		for (const { path, source } of changes) {
			if (source === null) this.files.delete(path);
			else {
				const file = { path, source, index: indexFile(path, source, this.keywords) };
				this.files.set(path, file);
				updated.push(file);
			}
		}
		// (A path set again keeps its place; new ones go last.)
		if (this.files.size !== known || changes.some((c) => c.source === null)) this.sort();
		this.rebuild();
		return updated;
	}

	/**
	 * Files by path, however they arrived. Where two notes claim the same id or
	 * title the first one has it, so notes that came with a pull must count as
	 * they will once the vault is opened again.
	 */
	private sort() {
		const files = [...this.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		this.files.clear();
		for (const [path, file] of files) this.files.set(path, file);
	}

	private rebuild() {
		this.nodes.clear();
		this.backlinks.clear();
		this.tags.clear();
		this.titles.clear();
		this.duplicates.clear();
		for (const file of this.files.values()) {
			if (file.index.excluded) continue;
			for (const node of file.index.nodes) {
				if (this.nodes.has(node.id)) this.duplicates.add(node.id);
				else this.nodes.set(node.id, node);
				for (const name of [node.title, ...node.aliases]) {
					const key = name.toLowerCase();
					if (!this.titles.has(key)) this.titles.set(key, node.id);
				}
				for (const tag of node.tags) {
					if (!this.tags.has(tag)) this.tags.set(tag, new Set());
					this.tags.get(tag)!.add(node.id);
				}
			}
		}
		this.byDest.clear();
		for (const file of this.files.values()) {
			// (A copy of a note has its ID too: its links are still its own.)
			const own = new Map(file.index.nodes.toReversed().map((n) => [n.id, n]));
			for (const link of file.index.links) {
				if (!this.nodes.has(link.source)) continue;
				const from = own.get(link.source) ?? this.nodes.get(link.source)!;
				const all = this.byDest.get(link.dest);
				if (all) all.push({ ...link, from });
				else this.byDest.set(link.dest, [{ ...link, from }]);
				// Like org-roam's backlinks buffer: `id:` links only (self-links included).
				if (link.type !== 'id' || !this.nodes.has(link.dest)) continue;
				if (!this.backlinks.has(link.dest)) this.backlinks.set(link.dest, []);
				this.backlinks.get(link.dest)!.push({ ...link, from });
			}
		}
	}

	/** What's in the vault, and what in the notes themselves makes links go wrong. */
	check(): VaultCheck {
		const claims = new Map<string, RoamNode[]>();
		for (const { index } of this.files.values())
			if (!index.excluded)
				for (const node of index.nodes)
					if (this.duplicates.has(node.id))
						claims.set(node.id, [...(claims.get(node.id) ?? []), node]);
		const links = [...this.byDest.values()].flat().filter((l) => l.type === 'id');
		return {
			notes: this.nodes.size,
			links: links.length,
			duplicates: [...claims.values()],
			broken: links.filter((l) => !this.nodes.has(l.dest)),
		};
	}

	/** The node id a link points to, if it points into the vault. */
	resolve(link: Pick<RoamLink, 'type' | 'dest'>): string | null {
		if (link.type === 'id') return this.nodes.has(link.dest) ? link.dest : null;
		if (link.type === 'roam') return this.titles.get(link.dest.toLowerCase()) ?? null;
		return null;
	}

	node(id: string): RoamNode | undefined {
		return this.nodes.get(id);
	}

	file(path: string): VaultFile | undefined {
		return this.files.get(path);
	}

	/** Links leaving a node (resolved within the vault), excluding those in child nodes. */
	forwardLinks(id: string): { link: RoamLink; node: RoamNode }[] {
		const node = this.nodes.get(id);
		if (!node) return [];
		const out: { link: RoamLink; node: RoamNode }[] = [];
		const seen = new Set<string>();
		for (const link of this.files.get(node.file)?.index.links ?? []) {
			if (link.source !== id) continue;
			const dest = this.resolve(link);
			const target = dest ? this.nodes.get(dest) : undefined;
			if (target && !seen.has(target.id)) {
				seen.add(target.id);
				out.push({ link, node: target });
			}
		}
		return out;
	}

	/**
	 * Reference backlinks: links and citations whose target is one of the
	 * node's `ROAM_REFS` (org-roam matches `links.dest` or `cite_key` to the ref).
	 */
	reflinksOf(id: string): { from: RoamNode; links: Backlink[] }[] {
		const node = this.nodes.get(id);
		if (!node) return [];
		const groups = new Map<RoamNode, { from: RoamNode; links: Backlink[] }>();
		for (const ref of node.refs)
			for (const link of this.byDest.get(ref.ref) ?? []) {
				const group = groups.get(link.from) ?? { from: link.from, links: [] };
				if (!group.links.some((l) => l.pos === link.pos && l.from.file === link.from.file))
					group.links.push(link);
				groups.set(link.from, group);
			}
		return [...groups.values()];
	}

	/** Backlinks grouped by the node they come from. */
	backlinksOf(id: string): { from: RoamNode; links: Backlink[] }[] {
		const groups = new Map<RoamNode, { from: RoamNode; links: Backlink[] }>();
		for (const link of this.backlinks.get(id) ?? []) {
			const group = groups.get(link.from) ?? { from: link.from, links: [] };
			group.links.push(link);
			groups.set(link.from, group);
		}
		return [...groups.values()];
	}

	/** The file-level node of a file, or its first node. */
	fileNode(path: string): RoamNode | undefined {
		const nodes = this.files.get(path)?.index.nodes ?? [];
		return nodes.find((n) => n.level === 0) ?? nodes[0];
	}

	/** Every headline carrying a TODO keyword or planning date (COMMENT and archived trees left out). */
	agenda(): AgendaItem[] {
		const items: AgendaItem[] = [];
		for (const file of this.files.values()) {
			if (file.index.excluded) continue;
			for (const h of file.index.headlines) {
				if ((!h.todo && !h.scheduled && !h.deadline) || agendaSkips(h)) continue;
				items.push({
					...h,
					file: file.path,
					node: (h.ownerId && this.nodes.get(h.ownerId)) || null,
				});
			}
		}
		return items;
	}

	/** `true` when a keyword is one of the file's (or the vault's) done states. */
	isDone(keyword: string | null, file?: string): boolean {
		if (!keyword) return false;
		const config = (file && this.files.get(file)?.index.keywords) || this.keywords;
		return config.doneKeywords.includes(keyword);
	}
}
