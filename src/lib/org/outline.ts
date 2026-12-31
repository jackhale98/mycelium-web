/// The outline of an org file, for folding as org's TAB and S-TAB do: each
/// heading's subtree (to the next heading at its level or above), its own
/// text (up to its first child), and its direct children.

import { lineLevel } from './headline';
import { inLiteralBlock, splitLines } from './text';

export interface OutlineHeading {
	/** Start of the heading line. */
	pos: number;
	/** End of the heading line (before its newline). */
	lineEnd: number;
	level: number;
	/** Where the subtree ends: the next heading at this level or above, or the end. */
	end: number;
	/** Where the heading's own text ends: its first child heading, or `end`. */
	bodyEnd: number;
	/** Indexes of its direct children in the outline. */
	children: number[];
	/** Index of its parent, or null at the top. */
	parent: number | null;
}

/** Every heading in `source`, in order (stars inside source and example blocks don't count). */
export function outline(source: string): OutlineHeading[] {
	const out: OutlineHeading[] = [];
	const stack: number[] = [];
	for (const line of splitLines(source)) {
		const level = lineLevel(line);
		if (!level) continue;
		const at = line.from;
		while (stack.length && out[stack[stack.length - 1]!]!.level >= level) {
			out[stack.pop()!]!.end = at;
		}
		const parent = stack.length ? stack[stack.length - 1]! : null;
		const index = out.length;
		out.push({
			pos: at,
			// Before the newline itself: a carriage return belongs to the line.
			lineEnd: line.eol ? line.end - 1 : line.end,
			level,
			end: source.length,
			bodyEnd: source.length,
			children: [],
			parent,
		});
		if (parent !== null) {
			const p = out[parent]!;
			if (!p.children.length) p.bodyEnd = at;
			p.children.push(index);
		}
		stack.push(index);
	}
	for (const h of out) if (!h.children.length) h.bodyEnd = h.end;
	return out;
}

/**
 * The text a fold hides, from the end of the heading line to `to` (a
 * subtree's end or its first child), without the newline before what
 * follows: null when there's nothing to hide.
 */
export function foldSpan(
	source: string,
	from: number,
	to: number,
): { from: number; to: number } | null {
	let end = to;
	if (end > from && source[end - 1] === '\n') end -= 1;
	return end > from ? { from, to: end } : null;
}

/** `#+STARTUP:` visibility (overview, content, showall), if the file sets one. */
export function startupVisibility(source: string): 'overview' | 'contents' | 'all' | null {
	let found: 'overview' | 'contents' | 'all' | null = null;
	for (const m of source.matchAll(/^[ \t]*#\+startup:[ \t]*(.*)$/gim)) {
		for (const word of m[1]!.toLowerCase().split(/\s+/)) {
			if (word === 'overview' || word === 'fold') found = 'overview';
			else if (word === 'content') found = 'contents';
			else if (word === 'showall' || word === 'showeverything' || word === 'nofold') found = 'all';
		}
	}
	return found;
}

/**
 * What hiding each drawer (`:PROPERTIES:`, `:LOGBOOK:`…) hides: from the end
 * of its first line to the end of `:END:`.
 */
export function drawerSpans(source: string): { from: number; to: number }[] {
	const out: { from: number; to: number }[] = [];
	/** The end of an open drawer's first line. */
	let open: number | null = null;
	for (const line of splitLines(source)) {
		if (inLiteralBlock(line)) continue;
		if (lineLevel(line)) open = null; // never closed: only text
		const name = /^[ \t]*:([\w-]+):[ \t]*$/.exec(line.text)?.[1]?.toLowerCase();
		if (!name) continue;
		if (name !== 'end') open ??= line.to;
		else if (open !== null) {
			out.push({ from: open, to: line.to });
			open = null;
		}
	}
	return out;
}

/** Whether a file opens with its drawers closed: org does, unless its `#+STARTUP:` says not to. */
export function hidesDrawers(source: string): boolean {
	let hide = true;
	for (const m of source.matchAll(/^[ \t]*#\+startup:[ \t]*(.*)$/gim))
		for (const word of m[1]!.toLowerCase().split(/\s+/)) {
			if (word === 'nohidedrawers' || word === 'showeverything') hide = false;
			else if (word === 'hidedrawers') hide = true;
		}
	return hide;
}
