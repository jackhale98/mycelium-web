/// Which vault files are text (org and friends) and which are binary
/// attachments, and their media types.

const TEXT = /\.(org|org_archive|txt|md|csv|tsv|el|json|ya?ml|tex|bib|html?|css|js|ts|py|sh)$/i;

/** Text files are edited and merged; anything else is kept as bytes. */
export const isTextPath = (path: string) => TEXT.test(path);

export interface DecodedText {
	/** The text, without a byte order mark. For `unreadable` files, only an approximation to show. */
	text: string;
	/** The file starts with a UTF-8 byte order mark, which has to be written back. */
	bom?: true;
	/** Not UTF-8 (Latin-1, say): writing `text` back would destroy characters. */
	unreadable?: true;
}

const strict = new TextDecoder('utf-8', { fatal: true });
const lenient = new TextDecoder();

/** A text file's bytes as text, noting what a plain decode would lose. */
export function decodeText(bytes: Uint8Array): DecodedText {
	const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
	try {
		// Decoding drops the byte order mark: with it, a file's first line wouldn't parse.
		return { text: strict.decode(bytes), ...(bom ? { bom } : {}) };
	} catch {
		return { text: lenient.decode(bytes), unreadable: true };
	}
}

export function encodeText(text: string, bom = false): Uint8Array {
	return new TextEncoder().encode(bom ? `\uFEFF${text}` : text);
}

/** A file that isn't UTF-8 is shown but never rewritten. */
export class NotUtf8 extends Error {
	constructor(path: string) {
		super(
			`${path} isn’t UTF-8 text, so it can be read here but not changed. Save it as UTF-8 first (in Emacs: C-x RET f utf-8 RET, then C-x C-s).`,
		);
	}
}

const TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	svg: 'image/svg+xml',
	bmp: 'image/bmp',
	ico: 'image/x-icon',
	pdf: 'application/pdf',
	mp3: 'audio/mpeg',
	mp4: 'video/mp4',
	webm: 'video/webm',
	txt: 'text/plain',
};

export function mediaType(path: string): string {
	const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
	return TYPES[ext] ?? 'application/octet-stream';
}
