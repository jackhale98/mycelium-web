/// The link the cursor is in, for the button that opens it on touch screens
/// (where there's no ⌘/Ctrl-click).

const LINK = /\[\[((?:[^\]\\]|\\.)+)\](?:\[((?:[^\]]|\](?!\]))*)\])?\]/g;
const URL = /\bhttps?:\/\/[^\s<>\]\[|]+[^\s<>\]\[|.,;:!?'")]/g;

export interface LinkHere {
	target: string;
	/** Its description, or null for a bare link. */
	text: string | null;
}

/** The link at column `at` of a line that the app can open, or null. */
export function linkAt(line: string, at: number): LinkHere | null {
	for (const m of line.matchAll(LINK)) {
		if (at < m.index || at > m.index + m[0].length) continue;
		return /^(https?|id|roam):/i.test(m[1]!) ? { target: m[1]!, text: m[2] || null } : null;
	}
	for (const m of line.matchAll(URL))
		if (at >= m.index && at <= m.index + m[0].length) return { target: m[0], text: null };
	return null;
}
