<script lang="ts">
	import { href, router } from '../router.svelte';
	import { app } from '../state.svelte';
	import { todayDate } from '../today.svelte';
	import Icon from './Icon.svelte';

	const route = $derived(router.route);
	const today = $derived(todayDate());

	// While the on-screen keyboard is up for typing, the bar steps aside: the
	// keyboard covers where it lives, and iOS would otherwise lift it above
	// the keyboard. Only while the keyboard is really there (a focused field
	// with the keyboard dismissed, as Android's back button leaves it, keeps
	// the bar).
	let editing = $state(false);
	let keyboard = $state(false);
	const typing = $derived(editing && keyboard);
	$effect(() => {
		const vv = window.visualViewport;
		if (!vv || !matchMedia('(pointer: coarse)').matches) return;
		const editable = (e: Event) => {
			// The editor lives in a shadow root: look at the real target.
			const t = e.composedPath()[0];
			return (
				t instanceof HTMLElement &&
				(t.isContentEditable ||
					t instanceof HTMLTextAreaElement ||
					(t instanceof HTMLInputElement &&
						!['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(t.type)))
			);
		};
		// (A focused field taken off the page reports it while the page is being
		// drawn, when nothing may change: a moment later.)
		let focused = false;
		const set = (to: boolean) => (e: FocusEvent) => {
			if (!editable(e)) return;
			focused = to;
			queueMicrotask(() => (editing = focused));
		};
		const on = set(true);
		const off = set(false);
		const measure = () => (keyboard = window.innerHeight - vv.height > 120);
		document.addEventListener('focusin', on);
		document.addEventListener('focusout', off);
		vv.addEventListener('resize', measure);
		measure();
		return () => {
			document.removeEventListener('focusin', on);
			document.removeEventListener('focusout', off);
			vv.removeEventListener('resize', measure);
		};
	});

	// The formatting bar sits on top of this one, when both show.
	let height = $state(0);
	$effect(() => {
		document.documentElement.style.setProperty('--nav-h', `${height}px`);
	});

	// The search button: tap to search, swipe up (or long-press) to capture.
	const SWIPE = 28;
	let startY: number | null = null;
	let lift = $state(0);
	let opened = false;
	let hold: ReturnType<typeof setTimeout> | null = null;

	function capture() {
		opened = true;
		closeMenu();
		lift = 0;
		startY = null;
		if (hold) clearTimeout(hold);
		navigator.vibrate?.(10);
		app.captureSheet = {};
	}
	function down(e: PointerEvent) {
		opened = false;
		startY = e.clientY;
		hold = setTimeout(capture, 550);
	}
	function move(e: PointerEvent) {
		if (startY === null) return;
		const dy = startY - e.clientY;
		if (Math.abs(dy) > 6 && hold) {
			clearTimeout(hold);
			hold = null;
		}
		lift = Math.max(0, Math.min(dy, 40));
		if (dy > SWIPE) capture();
	}
	function up() {
		startY = null;
		lift = 0;
		if (hold) clearTimeout(hold);
	}
	function click() {
		if (opened) {
			opened = false;
			return;
		}
		closeMenu();
		app.paletteOpen = true;
	}

	/** Its panel is above the bar: going to the page you're on closes it too. */
	const closeMenu = () => (app.navOpen = false);
</script>

<nav class="bar" class:typing bind:offsetHeight={height} aria-label="Quick navigation">
	<button
		type="button"
		class:open={app.navOpen}
		onclick={() => (app.navOpen = !app.navOpen)}
		aria-expanded={app.navOpen}
		aria-controls="app-sidebar"
		><span class="menu-icon"
			><Icon
				name={app.navOpen ? 'close' : 'menu'}
				size={20}
			/>{#if app.unsynced > 0 && !app.navOpen}<span
					class="badge"
					aria-label={`${app.unsynced} unsynced`}
				></span>{/if}</span
		><span>Menu</span></button
	>
	<a
		href={href.home()}
		aria-current={route.name === 'home' ? 'page' : undefined}
		onclick={closeMenu}><Icon name="home" size={20} /><span>Home</span></a
	>
	<button
		type="button"
		class="search"
		aria-label="Search"
		aria-describedby="search-capture-hint"
		style:transform={lift ? `translateY(${-lift}px)` : undefined}
		onpointerdown={down}
		onpointermove={move}
		onpointerup={up}
		onpointercancel={up}
		onpointerleave={up}
		oncontextmenu={(e) => e.preventDefault()}
		onclick={click}
		><span class="lift" aria-hidden="true"><Icon name="chevronUp" size={12} /></span><Icon
			name="search"
			size={22}
		/></button
	>
	<span id="search-capture-hint" class="sr-only">Swipe up or hold to capture</span>
	<a
		href={href.daily(today)}
		aria-current={route.name === 'daily' ? 'page' : undefined}
		onclick={closeMenu}><Icon name="calendar" size={20} /><span>Today</span></a
	>
	<a
		href={href.agenda()}
		aria-current={route.name === 'agenda' ? 'page' : undefined}
		onclick={closeMenu}><Icon name="agenda" size={20} /><span>Agenda</span></a
	>
</nav>

<style>
	.bar {
		position: fixed;
		inset: auto 0 0 0;
		z-index: 30;
		display: none;
		align-items: center;
		justify-content: space-around;
		padding: 0.35rem 0.5rem calc(0.35rem + env(safe-area-inset-bottom));
		border-top: 1px solid var(--border);
		background: color-mix(in oklab, var(--bg-raised) 90%, transparent);
		backdrop-filter: blur(16px) saturate(1.4);
	}
	a,
	button {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.15rem;
		/* An equal share of the width, so all five fit at any text size. */
		flex: 1 1 0;
		min-width: 0;
		padding: 0.3rem 0.25rem;
		border: 0;
		border-radius: 10px;
		background: none;
		color: var(--text-muted);
		font-size: min(0.66rem, 4.2vw);
		font-weight: 550;
		text-decoration: none;
	}
	a[aria-current='page'],
	.open {
		color: var(--accent);
	}
	.search {
		position: relative;
		display: grid;
		flex: none;
		place-items: center;
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		transition: transform 0.15s var(--ease);
		width: 3rem;
		min-width: 3rem;
		height: 3rem;
		border-radius: 50%;
		background: var(--accent);
		color: var(--on-accent);
		box-shadow: var(--shadow-md);
	}
	/* A hint that the button also swipes up. */
	.lift {
		position: absolute;
		top: 0.15rem;
		left: 50%;
		display: grid;
		opacity: 0.75;
		transform: translateX(-50%);
	}
	.search > :global(svg:last-child) {
		margin-top: 0.3rem;
	}
	.menu-icon {
		position: relative;
		display: grid;
	}
	.badge {
		position: absolute;
		top: -2px;
		right: -4px;
		width: 9px;
		height: 9px;
		border: 2px solid var(--bg-raised);
		border-radius: 50%;
		background: var(--todo);
	}
	@media (max-width: 960px) {
		.bar {
			display: flex;
		}
		.bar.typing {
			display: none;
		}
	}
</style>
