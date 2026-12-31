<script lang="ts">
	// What's written under a heading (not its dates, drawers or subheadings),
	// rendered, with its checkboxes and links working.
	import type { OrgNode, Section } from 'uniorg';
	import { endOf, entryTextSpan, startOf } from '$lib/org';
	import { app } from '../state.svelte';
	import Blocks from './OrgBlocks.svelte';

	let { path, pos }: { path: string; pos: number } = $props();

	/** The text's own blocks, from the file's tree. */
	const nodes = $derived.by((): OrgNode[] => {
		void app.rev;
		const file = app.vault.file(path);
		const span =
			file && entryTextSpan(file.source, pos, file.index.keywords, app.logSettings.logIntoDrawer);
		const tree = span && app.tree(path);
		if (!tree) return [];
		const find = (list: readonly OrgNode[]): Section | null => {
			for (const n of list) {
				if (n.type !== 'section') continue;
				const h = n.children.find((c) => c.type === 'headline');
				if (h && startOf(h) === pos) return n;
				const inner = find(n.children as OrgNode[]);
				if (inner) return inner;
			}
			return null;
		};
		return ((find(tree.children as OrgNode[])?.children ?? []) as OrgNode[]).filter(
			(n) => n.type !== 'headline' && n.type !== 'section' && endOf(n) > span.from,
		);
	});
</script>

<Blocks {nodes} ctx={{ path, levelOffset: 1, interactive: true }} />
