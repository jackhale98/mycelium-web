/// Moving a heading in its outline. Each heading has a grip: drag it to where
/// it should go, or tap it for a bar with up, down, in and out. Meanwhile the
/// note shows its headings alone, so nowhere is far away.
///
/// A drag keeps the heading's level, and a line shows the nearest place that
/// takes it; dragging sideways changes the level. What's under a heading goes
/// with it, and never the headings around it.

import { flushSync } from 'svelte';
import { outline, placeInward, placeOutward, placesFor, type Place } from '$lib/org';
import { app } from '../state.svelte';

export interface Held {
	path: string;
	pos: number;
	/** The heading that is this page's note: nothing leaves it. */
	root: number | null;
}

/** How far sideways changes the level by one, in pixels. */
const SIDEWAYS = 40;
/** How far a press moves before it's a drag. */
const SLOP = 6;
/** How near the top or bottom of the screen a drag scrolls the page. */
const EDGE = 90;

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const sections = (within: Element) =>
	[...within.querySelectorAll<HTMLElement>('.org-section[data-own]')].filter(
		(el) => el.getClientRects().length > 0,
	);
const posOf = (el: HTMLElement) => Number(el.dataset['pos']);
const rowOf = (el: HTMLElement) => el.querySelector<HTMLElement>('.heading-row')!;

/** What scrolls the page `el` is on. */
function scrollerOf(el: Element): Element {
	for (let p = el.parentElement; p; p = p.parentElement)
		if (/auto|scroll/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight)
			return p;
	return document.scrollingElement ?? document.documentElement;
}

class Arrange {
	/** The heading being moved; its note shows only its headings. */
	held = $state<Held | null>(null);
	/** Being dragged, rather than moved with the bar. */
	dragging = $state(false);
	/** Where the line goes, on the screen, while dragging. */
	line = $state<{ x: number; y: number; width: number } | null>(null);
	/** The heading under the finger. */
	ghost = $state<{ x: number; y: number; width: number } | null>(null);

	/** The level it started at: moving past shallow places doesn't lose it. */
	#level = 1;
	#within: HTMLElement | null = null;

	#counted = { source: '', all: [] as ReturnType<typeof outline> };
	#outline(path: string) {
		const source = app.vault.file(path)?.source ?? '';
		if (this.#counted.source !== source) this.#counted = { source, all: outline(source) };
		return this.#counted.all;
	}

	/** Is there anywhere to move a heading of this page to? */
	possible(path: string, root: number | null): boolean {
		const all = this.#outline(path);
		if (root === null) return all.length > 1;
		const top = all.find((h) => h.pos === root);
		return !!top && all.filter((h) => h.pos > root && h.pos < top.end).length > 1;
	}

	heading(held: Held | null = this.held) {
		return held ? (this.#outline(held.path).find((h) => h.pos === held.pos) ?? null) : null;
	}

	#places(level: number): Place[] {
		const { held } = this;
		const source = held && app.vault.file(held.path)?.source;
		if (!held || !source || !this.#within) return [];
		const shown = new Set(sections(this.#within).map(posOf));
		return placesFor(source, held.pos, level, held.root, (pos) => shown.has(pos));
	}

	/**
	 * Show the headings alone, or everything again, with one heading staying
	 * where it is on the screen. `exact`: with room made around the outline if
	 * the page can't scroll that far (it's under a finger).
	 */
	#show(change: () => void, pos: () => number, { top, exact }: { top?: number; exact?: boolean }) {
		const within = this.#within;
		if (!within) return flushSync(change);
		const find = () => sections(within).find((el) => posOf(el) === pos());
		const was = top ?? find()?.getBoundingClientRect().top;
		flushSync(change);
		// Room to scroll in, which a page that got shorter may not have.
		within.style.paddingBlock = exact ? `0 ${innerHeight}px` : '';
		const now = find();
		if (!now || was === undefined) return;
		const off = () => now.getBoundingClientRect().top - was;
		scrollerOf(now).scrollTop += off();
		const rest = -off();
		if (!exact || rest <= 0) return;
		within.style.paddingTop = `${rest}px`;
		// Padding keeps margins from collapsing: what they add comes off again.
		within.style.paddingTop = `${Math.max(0, rest - off())}px`;
	}

	/** Take hold of a heading: the bar moves it from here. */
	hold(grip: HTMLElement, held: Held, dragging = false) {
		this.#within = grip.closest('.prose');
		this.#level = this.heading(held)?.level ?? 1;
		this.#show(
			() => {
				this.held = held;
				this.dragging = dragging;
			},
			() => held.pos,
			{ exact: dragging },
		);
		if (!dragging) this.#element()?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}

	release() {
		const { held } = this;
		if (!held) return;
		this.#show(
			() => {
				this.held = null;
				this.dragging = false;
				this.line = this.ghost = null;
			},
			() => held.pos,
			{},
		);
	}

	/** Put it somewhere; false if it's there already, or the file can't be changed now. */
	#put(place: { at: number; level: number }): boolean {
		const { held } = this;
		const h = this.heading();
		if (!held || !h || (place.at === held.pos && place.level === h.level)) return false;
		const pos = app.placeHeading(held.path, held.pos, place.at, place.level);
		if (pos === null) return false;
		this.held = { ...held, pos };
		return true;
	}

	#step(by: 1 | -1): Place | undefined {
		const places = this.#places(this.#level);
		const here = places.findIndex((p) => p.at === this.held?.pos);
		return here === -1 ? undefined : places[here + by];
	}
	#side(by: 1 | -1) {
		const { held } = this;
		const source = held && app.vault.file(held.path)?.source;
		if (!held || !source) return null;
		return by === 1
			? placeInward(source, held.pos, held.root)
			: placeOutward(source, held.pos, held.root);
	}
	can(way: 'up' | 'down' | 'in' | 'out'): boolean {
		if (way === 'up' || way === 'down') return !!this.#step(way === 'up' ? -1 : 1);
		return !!this.#side(way === 'in' ? 1 : -1);
	}
	/** Move it one place, or a level in or out. */
	go(way: 'up' | 'down' | 'in' | 'out') {
		const place =
			way === 'up' || way === 'down'
				? this.#step(way === 'up' ? -1 : 1)
				: this.#side(way === 'in' ? 1 : -1);
		const within = this.#within;
		if (!place || !within) return;
		const top = within.getBoundingClientRect().top;
		let moved = false;
		flushSync(() => (moved = this.#put(place)));
		if (!moved) return;
		if (way === 'in' || way === 'out') this.#level = place.level;
		// An Undo bar may have come in above: the page stays still around it.
		const scroller = scrollerOf(within);
		scroller.scrollTop += within.getBoundingClientRect().top - top;
		this.#element()?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
	}

	#element() {
		const { held } = this;
		const el = this.#within && sections(this.#within).find((s) => posOf(s) === held?.pos);
		return el ? rowOf(el) : null;
	}
	/** The grip of the heading being moved, to give the keyboard back to. */
	grip(): HTMLElement | null {
		return this.#element()?.querySelector<HTMLElement>('.grip') ?? null;
	}

	/** Drag a heading, from where it was pressed until `end`. */
	drag(grip: HTMLElement, held: Held, from: { x: number; y: number }) {
		this.hold(grip, held, true);
		const within = this.#within;
		const own = this.heading();
		const row = this.#element();
		if (!within || !own || !row) {
			this.release();
			return null;
		}
		navigator.vibrate?.(10);
		const scroller = scrollerOf(within);
		// Nothing changes size while it's dragged: rows are measured once.
		const origin = within.getBoundingClientRect().top;
		const rows = new Map(
			sections(within).map((el) => {
				const r = rowOf(el).getBoundingClientRect();
				return [posOf(el), { top: r.top - origin, bottom: r.bottom - origin }];
			}),
		);
		const first = Math.min(
			...[...rows].filter(([p]) => p < own.pos || p >= own.end).map(([, r]) => r.top),
		);
		const all = new Map<number, Place[]>();
		const top = this.#top(held);
		const source = app.vault.file(held.path)?.source;
		const placesAt = (level: number) => {
			const l = Math.max(top, level);
			if (!all.has(l)) all.set(l, this.#places(l));
			return all.get(l)!;
		};
		const y = (p: Place) => (p.after === null ? first - 2 : rows.get(p.after)!.bottom + 2);
		const last = Math.max(...[...rows.values()].map((r) => r.bottom));
		const step = parseFloat(getComputedStyle(within).fontSize) * 1.1;
		const at = { ...from };
		let place: Place | null = null;

		const update = () => {
			const box = within.getBoundingClientRect();
			const places = placesAt(own.level + Math.trunc((at.x - from.x) / SIDEWAYS));
			const pointer = at.y - box.top;
			place = null;
			for (const p of places)
				if (!place || Math.abs(y(p) - pointer) < Math.abs(y(place) - pointer)) place = p;
			const x = box.left + (place ? place.level - top : 0) * step;
			this.line = place && { x, y: box.top + y(place), width: box.right - x };
			this.ghost = { x: box.left, y: at.y, width: box.width };
		};
		let frame = 0;
		const scroll = () => {
			const visible = scroller === document.scrollingElement;
			const box = visible ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
			const nav = parseFloat(
				getComputedStyle(document.documentElement).getPropertyValue('--nav-h'),
			);
			// Towards an edge: one it only started near isn't asked for.
			const low = box.bottom - EDGE - (nav || 0);
			const more = within.getBoundingClientRect().top + last > low;
			const over = more ? Math.min(at.y - low, at.y - from.y - SLOP * 2) : 0;
			const under = Math.min(box.top + EDGE - at.y, from.y - at.y - SLOP * 2);
			const by = over > 0 ? over : under > 0 ? -under : 0;
			if (by) {
				scroller.scrollTop += Math.max(-12, Math.min(12, by / 6));
				update();
			}
			frame = requestAnimationFrame(scroll);
		};
		update();
		frame = requestAnimationFrame(scroll);
		return {
			move: (to: { x: number; y: number }) => {
				at.x = to.x;
				at.y = to.y;
				update();
			},
			end: (drop: boolean) => {
				cancelAnimationFrame(frame);
				const y = this.line?.y;
				// The places are of the text as it was when the drag began.
				const same = app.vault.file(held.path)?.source === source;
				const put = drop && same && !!place && this.#put(place);
				const pos = this.held?.pos ?? held.pos;
				this.#show(
					() => {
						this.held = null;
						this.dragging = false;
						this.line = this.ghost = null;
					},
					() => pos,
					put && y !== undefined ? { top: y } : {},
				);
				if (!put || reduced()) return;
				const el = sections(within).find((s) => posOf(s) === pos);
				if (el)
					rowOf(el).animate(
						[{ backgroundColor: 'var(--accent-soft)' }, { backgroundColor: 'transparent' }],
						{ duration: 1200, easing: 'ease-out' },
					);
			},
		};
	}

	/** The level of the page's top headings. */
	#top(held: Held): number {
		const all = this.#outline(held.path);
		const root = held.root === null ? null : all.find((h) => h.pos === held.root);
		return root ? root.level + 1 : 1;
	}
	/** How deep a heading is on its page, from 0. */
	depth(held: Held, level: number): number {
		return Math.max(0, level - this.#top(held));
	}
}

export const arrange = new Arrange();

/** A heading's grip: drags it, or (tapped, or with the keyboard) opens the bar. */
export function grip(node: HTMLElement, held: Held) {
	let what = held;
	let from: { x: number; y: number } | null = null;
	let drag: ReturnType<Arrange['drag']> = null;
	let dragged = false;

	const down = (e: PointerEvent) => {
		dragged = false;
		if (e.button !== 0 || !e.isPrimary) return;
		from = { x: e.clientX, y: e.clientY };
		node.setPointerCapture(e.pointerId);
	};
	const move = (e: PointerEvent) => {
		if (!from) return;
		if (!drag) {
			const [dx, dy] = [Math.abs(e.clientX - from.x), Math.abs(e.clientY - from.y)];
			if (dragged || Math.hypot(dx, dy) < SLOP) return;
			dragged = true;
			// A finger going sideways is swiping the row.
			if (e.pointerType === 'touch' && dx > dy && node.closest('.swipe')) return;
			drag = arrange.drag(node, what, from);
		}
		drag?.move({ x: e.clientX, y: e.clientY });
	};
	const stop = (drop: boolean) => {
		from = null;
		const d = drag;
		drag = null;
		d?.end(drop);
	};
	const up = () => stop(true);
	const cancel = () => stop(false);
	const key = (e: KeyboardEvent) => {
		if (e.key !== 'Escape' || !drag) return;
		e.preventDefault();
		e.stopPropagation();
		stop(false);
	};
	const click = () => {
		// The end of a drag isn't a tap.
		if (dragged) dragged = false;
		else if (arrange.held?.pos === what.pos) arrange.release();
		else arrange.hold(node, what);
	};
	node.addEventListener('pointerdown', down);
	node.addEventListener('pointermove', move);
	node.addEventListener('pointerup', up);
	node.addEventListener('pointercancel', cancel);
	node.addEventListener('click', click);
	window.addEventListener('keydown', key, true);
	return {
		update: (next: Held) => (what = next),
		destroy: () => {
			cancel();
			node.removeEventListener('pointerdown', down);
			node.removeEventListener('pointermove', move);
			node.removeEventListener('pointerup', up);
			node.removeEventListener('pointercancel', cancel);
			node.removeEventListener('click', click);
			window.removeEventListener('keydown', key, true);
		},
	};
}
