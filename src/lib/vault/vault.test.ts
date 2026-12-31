import { describe, expect, it } from 'vitest';
import { indexFileTree } from '$lib/org';
import { buildSearch } from './search';
import { Vault } from './vault';

const vault = Vault.fromSources({
	'a.org':
		':PROPERTIES:\n:ID: a\n:ROAM_ALIASES: Alpha\n:END:\n#+title: A note\nLinks to [[id:b][B]] and [[roam:Gamma]].\n',
	'b.org':
		':PROPERTIES:\n:ID: b\n:END:\n#+title: B note\n#+filetags: :x:\n* TODO Task\nDEADLINE: <2026-01-01 Thu>\n* Child\n:PROPERTIES:\n:ID: b1\n:END:\nBack to [[id:a][A]].\n',
	'c.org': ':PROPERTIES:\n:ID: c\n:END:\n#+title: Gamma\n',
});

describe('Vault', () => {
	it('builds backlinks grouped by source', () => {
		expect(vault.backlinksOf('b').map((g) => g.from.id)).toEqual(['a']);
		expect(vault.backlinksOf('a').map((g) => g.from.id)).toEqual(['b1']);
		// org-roam counts only id: links as backlinks; roam: links still navigate.
		expect(vault.backlinksOf('c')).toEqual([]);
		expect(vault.resolve({ type: 'roam', dest: 'Gamma' })).toBe('c');
	});

	it('finds reference backlinks to ROAM_REFS, like org-roam', () => {
		const v = Vault.fromSources({
			'paper.org':
				':PROPERTIES:\n:ID: p\n:ROAM_REFS: @smith2020 https://example.com/post\n:END:\n#+title: Paper\n',
			'notes.org':
				':PROPERTIES:\n:ID: n\n:END:\n#+title: Notes\nSee [cite:@smith2020] and [[https://example.com/post][the post]].\n',
			'self.org': ':PROPERTIES:\n:ID: s\n:END:\n#+title: Self\n[[id:s][me]]\n',
		});
		const groups = v.reflinksOf('p');
		expect(groups.map((g) => g.from.id)).toEqual(['n']);
		expect(groups[0]!.links.map((l) => l.type).sort()).toEqual(['cite', 'https']);
		expect(v.backlinksOf('s').map((g) => g.from.id)).toEqual(['s']);
	});

	it('resolves forward links and tags', () => {
		expect(vault.forwardLinks('a').map((l) => l.node.id)).toEqual(['b', 'c']);
		expect([...(vault.tags.get('x') ?? [])]).toEqual(['b', 'b1']);
	});

	it('collects agenda items with their owning node', () => {
		const [item] = vault.agenda();
		expect(item).toMatchObject({ title: 'Task', todo: 'TODO', file: 'b.org' });
		expect(item!.node?.id).toBe('b');
	});

	it('searches titles, aliases and prefixes', () => {
		const search = buildSearch(vault);
		expect(search.search('alph')[0]?.id).toBe('a');
		expect(search.search('gamm')[0]?.id).toBe('c');
	});

	it('leaves COMMENT and archived trees out of the agenda, not out of the notes', () => {
		const v = Vault.fromSources({
			'a.org': [
				':PROPERTIES:',
				':ID: a',
				':END:',
				'* TODO Open',
				'* TODO COMMENT Parked',
				'** TODO Under it',
				'* Archive :ARCHIVE:',
				'** TODO Filed',
				':PROPERTIES:',
				':ID: filed',
				':END:',
				'* TODO Last',
				'',
			].join('\n'),
		});
		expect(v.agenda().map((i) => i.title)).toEqual(['Open', 'Last']);
		const { index } = v.file('a.org')!;
		expect(index.headlines).toHaveLength(6);
		expect(index.headlines.map((h) => h.commented)).toEqual([
			false,
			true,
			true,
			false,
			false,
			false,
		]);
		expect(v.nodes.has('filed')).toBe(true);
		expect(index.text).toContain('Under it');
		expect(indexFileTree('a.org', v.file('a.org')!.source).headlines).toEqual(index.headlines);
	});
});

describe('a vault whose files change', () => {
	const note = (id: string, title: string, body = '') =>
		`:PROPERTIES:\n:ID: ${id}\n:END:\n#+title: ${title}\n\n${body}\n`;
	const shape = (v: Vault) => ({
		files: [...v.files.keys()],
		nodes: [...v.nodes].map(([id, n]) => [id, n.file]),
		titles: [...v.titles],
		tags: [...v.tags].map(([t, ids]) => [t, [...ids]]),
		backlinks: [...v.backlinks].map(([id, l]) => [id, l.map((b) => [b.from.file, b.pos])]),
		duplicates: [...v.duplicates],
	});

	it('is what it would be read afresh, whatever came and went', () => {
		// Few ids, titles and paths, so that they clash.
		let seed = 7;
		const pick = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
		const files: Record<string, string> = {};
		const live = Vault.fromSources({});
		for (let round = 0; round < 150; round++) {
			const changes = Array.from({ length: 1 + pick(4) }, () => ({
				path: `${'abcdefgh'[pick(8)]}.org`,
				source:
					pick(4) === 0
						? null
						: note(
								`n${pick(6)}`,
								`Title ${pick(4)}`,
								`[[id:n${pick(6)}][x]] [[id:n${pick(6)}][y]]`,
							),
			}));
			live.apply(changes);
			for (const { path, source } of changes)
				if (source === null) delete files[path];
				else files[path] = source;
			expect(shape(live)).toEqual(shape(Vault.fromSources({ ...files })));
		}
	});

	it('keeps the links of a copied note apart from the first one’s', () => {
		const v = Vault.fromSources({
			'a.org': note('a', 'A', 'See [[id:b][B]].'),
			'b.org': note('b', 'B'),
			'copy.org': note('a', 'A', 'See [[id:b][B]].'),
		});
		expect(v.backlinksOf('b').map((g) => [g.from.file, g.links.length])).toEqual([
			['a.org', 1],
			['copy.org', 1],
		]);
		const { duplicates, notes, links, broken } = v.check();
		expect(duplicates.map((d) => d.map((n) => n.file))).toEqual([['a.org', 'copy.org']]);
		expect([notes, links, broken.length]).toEqual([2, 2, 0]);
	});
});
