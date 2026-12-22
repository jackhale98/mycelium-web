/// Differential test: the fast scanner must agree with the uniorg-based
/// reference extractor on every fixture and demo file.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { indexFileTree, type FileIndex } from '../roam';
import { inlinePlain, scanFile } from '../scan';

const roots = ['../../../../tests/fixtures', '../../../demo/vault'].map((p) =>
	fileURLToPath(new URL(p, import.meta.url)),
);
const files = (dir: string): string[] =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? files(path) : name.endsWith('.org') ? [path] : [];
	});
const keywords = { todoKeywords: ['TODO', 'NEXT'], doneKeywords: ['DONE'] };

/** The parts of an index that the app relies on, in comparable form. */
function essentials(idx: FileIndex, source: string) {
	return {
		title: idx.title,
		excluded: idx.excluded,
		filetags: idx.filetags,
		nodes: idx.nodes.map((n) => ({
			...n,
			scheduled: n.scheduled?.raw ?? null,
			deadline: n.deadline?.raw ?? null,
		})),
		headlines: idx.headlines.map((h) => ({
			...h,
			scheduled: h.scheduled?.raw ?? null,
			deadline: h.deadline?.raw ?? null,
			closed: h.closed?.raw ?? null,
		})),
		links: idx.links
			.filter(
				(l) =>
					(l.type === 'id' || l.type === 'roam' || l.type === 'file' || l.type === 'https') &&
					// Bare URLs make no backlinks, and the fast scanner skips them.
					source.startsWith('[[', l.pos),
			)
			.map((l) => ({
				source: l.source,
				dest: l.dest,
				type: l.type,
				pos: l.pos,
				end: l.end,
				description: l.description,
			})),
	};
}

describe('scanner agrees with the tree extractor', () => {
	for (const root of roots) {
		for (const path of files(root)) {
			const name = path.slice(root.length + 1);
			it(name, () => {
				const source = readFileSync(path, 'utf8');
				expect(essentials(scanFile(name, source, keywords), source)).toEqual(
					essentials(indexFileTree(name, source, keywords), source),
				);
			});
		}
	}

	it('handles tricky inline content', () => {
		const source = [
			':PROPERTIES:',
			':ID: f',
			':END:',
			'#+title: Tricky',
			'Text with =[[id:verbatim]]= and ~[[id:code]]~ then [[id:real][a *bold* desc]].',
			'',
			'# [[id:commented]]',
			': [[id:fixed-width]]',
			'#+begin_example',
			'[[id:example]]',
			'#+end_example',
			'#+begin_quote',
			'Quoted [[id:quoted]] link',
			'#+end_quote',
			'- item one [[id:item]]',
			'  continued [[id:continued]]',
			'* Heading with [[id:in-title][link]] :tag:',
			':LOGBOOK:',
			'- State "DONE" [[id:logbook]]',
			':END:',
			'| cell [[id:cell]] |',
		].join('\n');
		expect(essentials(scanFile('t.org', source, keywords), source)).toEqual(
			essentials(indexFileTree('t.org', source, keywords), source),
		);
	});
});

describe('inlinePlain', () => {
	it('strips markup like org does', () => {
		expect(inlinePlain('A *bold* /it/ =v= [[id:x][desc]] [[https://e.com]] [1/3]')).toBe(
			'A bold it v desc //e.com',
		);
	});
});

describe('links outside paragraphs (org-roam-db-extra-links-elements)', () => {
	const source = [
		':PROPERTIES:',
		':ID:       f1',
		':SOURCE:   [[id:a][A]]',
		':ROAM_REFS: [[https://example.com]]',
		':END:',
		'#+title: File',
		'#+related: [[id:b][B]]',
		'#+transclude: [[id:c]]',
		'* Heading',
		':PROPERTIES:',
		':ID:       h1',
		':SEE:      [[id:d]]',
		':END:',
		'Body [[id:e]]',
		'',
	].join('\n');

	it('records links in property values and keywords, but not ROAM_REFS or #+transclude', () => {
		for (const index of [scanFile('t.org', source), indexFileTree('t.org', source)]) {
			expect(index.links.map((l) => [l.source, l.dest])).toEqual([
				['f1', 'a'],
				['f1', 'b'],
				['h1', 'd'],
				['h1', 'e'],
			]);
		}
		const scanned = scanFile('t.org', source).links;
		expect(scanned.map((l) => source.slice(l.pos, l.end))).toEqual([
			'[[id:a][A]]',
			'[[id:b][B]]',
			'[[id:d]]',
			'[[id:e]]',
		]);
	});
});

describe('citations', () => {
	it('records org-cite keys like the tree indexer, skipping inline code', () => {
		const source =
			':PROPERTIES:\n:ID: n\n:END:\n#+title: N\nSee [cite/t:see @smith2020 p. 4;@doe-1999] and =[cite:@no]=.\n* H\n:PROPERTIES:\n:ID: h\n:END:\n- [cite:@a.b]\n';
		const keys = (idx: FileIndex) =>
			idx.links.filter((l) => l.type === 'cite').map((l) => [l.source, l.dest]);
		expect(keys(scanFile('n.org', source))).toEqual([
			['n', 'smith2020'],
			['n', 'doe-1999'],
			['h', 'a.b'],
		]);
		expect(keys(scanFile('n.org', source))).toEqual(keys(indexFileTree('n.org', source)));
		const first = scanFile('n.org', source).links.find((l) => l.type === 'cite')!;
		expect(source.slice(first.pos, first.end)).toBe('@smith2020');
	});
});

describe('agenda fields', () => {
	const source = [
		'#+CATEGORY: Home',
		'* Garden',
		':PROPERTIES:',
		':CATEGORY: Outdoors',
		':END:',
		'** TODO Plant garlic',
		':PROPERTIES:',
		':Effort:   1:30',
		':END:',
		'* TODO Pay bills',
		'',
	].join('\n');

	it('inherits CATEGORY like org-get-category and reads Effort', () => {
		for (const index of [scanFile('house.org', source), indexFileTree('house.org', source)]) {
			const [garden, garlic, bills] = index.headlines;
			expect([garden!.category, garlic!.category, bills!.category]).toEqual([
				'Outdoors',
				'Outdoors',
				'Home',
			]);
			expect(garlic!.effort).toBe(90);
			expect(garlic!.topPos).toBe(garden!.pos);
			expect(bills!.topPos).toBe(bills!.pos);
		}
		expect(scanFile('notes/house.org', '* TODO x\n').headlines[0]!.category).toBe('house');
	});
});

describe('a long table of links', () => {
	it('is indexed row by row', () => {
		const rows = Array.from({ length: 8000 }, (_, i) => `| [[id:n${i}][Note ${i}]] | text |`);
		const source = `:PROPERTIES:\n:ID: a\n:END:\n${rows.join('\n')}\n`;
		const start = performance.now();
		const { links } = scanFile('a.org', source);
		// Took over three seconds when each link walked back over the whole table.
		expect(performance.now() - start).toBeLessThan(1000);
		expect(links).toHaveLength(8000);
		expect(links[7999]!.context).toBe(rows[7999]);
	});
});
