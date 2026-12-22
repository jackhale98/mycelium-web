/// Today's date, shared by every page and kept current: the app stays open for
/// days (installed, or in a tab), so it's checked every so often, and at once
/// when the app comes back into view (timers sleep with the device).
///
///   const today = $derived(todayDate());

import { untrack } from 'svelte';
import { localNow } from './state.svelte';

const hourNow = () => new Date().getHours();

let date = $state(localNow().date);
let hour = $state(hourNow());

if (typeof window !== 'undefined') {
	const check = () => {
		date = localNow().date;
		hour = hourNow();
	};
	setInterval(check, 15_000);
	document.addEventListener('visibilitychange', check);
	window.addEventListener('focus', check);
}

/** Today, `YYYY-MM-DD`. Reactive: what's worked out from it follows past midnight. */
export const todayDate = (): string => date;

/** The hour of the day, 0 to 23, just as reactive. */
export const currentHour = (): number => hour;

/**
 * In a page's setup: run `follow` when the day changes while it's open, for a
 * date it keeps of its own (the week or month shown), to move on if it was
 * the current one.
 */
export function onNewDay(follow: (was: string, now: string) => void) {
	let was = date;
	$effect(() => {
		const now = date;
		if (now === was) return;
		const before = was;
		was = now;
		untrack(() => follow(before, now));
	});
}
