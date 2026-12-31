import {
	addDays,
	agendaSkips,
	appointmentsIn,
	floatDates,
	headingTime,
	dayNameFor,
	getProperties,
	isHabit,
	matches,
	parseMatch,
	timestampDates,
	type Appointment,
	type OrgTimestamp,
} from '$lib/org';
import type { AgendaItem, Vault } from '$lib/vault/vault';

export interface AgendaGroups {
	overdue: AgendaItem[];
	today: AgendaItem[];
	upcoming: AgendaItem[];
	later: AgendaItem[];
	unscheduled: AgendaItem[];
	done: AgendaItem[];
}

/** The planning date that puts an item where it is in the agenda. */
export interface AgendaStamp {
	kind: 'SCHEDULED' | 'DEADLINE';
	ts: OrgTimestamp;
}

/**
 * Which of an item's two dates counts today: a deadline that's here or past,
 * else a schedule that is, else whichever comes first. For a list of another
 * day (`day`), the one that falls on it. Groups, order and the date shown all
 * come from this, so an item always shows why it's where it is.
 */
export function agendaStamp(
	item: Pick<AgendaItem, 'scheduled' | 'deadline'>,
	today: string,
	day: string = today,
): AgendaStamp | null {
	const both: AgendaStamp[] = [];
	if (item.deadline) both.push({ kind: 'DEADLINE', ts: item.deadline });
	if (item.scheduled) both.push({ kind: 'SCHEDULED', ts: item.scheduled });
	const here =
		day !== today && both.find((s) => s.ts.active && timestampDates(s.ts, day, day).length > 0);
	if (here) return here;
	const reached = both.find((s) => s.ts.date <= today);
	return reached ?? both.sort((a, b) => a.ts.date.localeCompare(b.ts.date))[0] ?? null;
}

/** The stamp giving an item a time on `day`: the one shown, or else its other date. */
export function timedStamp(
	item: Pick<AgendaItem, 'scheduled' | 'deadline'>,
	today: string,
	day: string = today,
): OrgTimestamp | null {
	const all = [agendaStamp(item, today, day)?.ts, item.scheduled, item.deadline];
	return all.find((ts) => ts?.date === day && ts.time) ?? null;
}

const PRIORITY_ORDER = (p: string | null) => (p ? p.charCodeAt(0) : 1000);

/** Split open tasks by when they're due, org-agenda style. */
export function groupAgenda(
	vault: Vault,
	today: string,
	horizon = 7,
	keep: (item: AgendaItem) => boolean = () => true,
): AgendaGroups {
	const groups: AgendaGroups = {
		overdue: [],
		today: [],
		upcoming: [],
		later: [],
		unscheduled: [],
		done: [],
	};
	const end = addDays(today, horizon);
	for (const item of vault.agenda()) {
		if (!keep(item)) continue;
		if (vault.isDone(item.todo, item.file)) {
			groups.done.push(item);
			continue;
		}
		const due = agendaStamp(item, today)?.ts;
		// Habits are shown on today's agenda only (org-habit-show-habits-only-for-today),
		// however late: their graph shows how late.
		if (item.scheduled && itemIsHabit(vault, item)) {
			if (item.scheduled!.date <= today) groups.today.push(item);
			continue;
		}
		if (!due) {
			if (item.todo) groups.unscheduled.push(item);
		} else if (due.date < today) groups.overdue.push(item);
		else if (due.date === today) groups.today.push(item);
		else if (due.date <= end) groups.upcoming.push(item);
		else groups.later.push(item);
	}
	const date = (i: AgendaItem) => agendaStamp(i, today)?.ts.date ?? '';
	const time = (i: AgendaItem) =>
		(timedStamp(i, today) ?? agendaStamp(i, today)?.ts)?.time?.padStart(5, '0') ?? '99:99';
	const byDate = (a: AgendaItem, b: AgendaItem) =>
		date(a).localeCompare(date(b)) ||
		time(a).localeCompare(time(b)) ||
		PRIORITY_ORDER(a.priority) - PRIORITY_ORDER(b.priority);
	for (const list of [groups.overdue, groups.today, groups.upcoming, groups.later])
		list.sort(byDate);
	groups.unscheduled.sort((a, b) => PRIORITY_ORDER(a.priority) - PRIORITY_ORDER(b.priority));
	groups.done.sort((a, b) => (b.closed?.date ?? '').localeCompare(a.closed?.date ?? ''));
	return groups;
}

// ---------------------------------------------------------------- week

export interface AgendaDay {
	date: string;
	items: AgendaItem[];
}

/** The Monday on or before `date` (org-agenda-start-on-weekday 1). */
export function weekStart(date: string): string {
	const back =
		(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(dayNameFor(date)) + 7) % 7;
	return addDays(date, -back);
}

/** Which headings are habits, per file, re-read only when the file changes. */
const habitCache = new Map<string, { source: string; byPos: Map<number, boolean> }>();
/** `isHabit` for an agenda item, remembered until its file changes (the agenda asks a lot). */
export function itemIsHabit(vault: Vault, item: AgendaItem): boolean {
	const file = vault.file(item.file);
	if (!file) return false;
	let hit = habitCache.get(file.path);
	if (!hit || hit.source !== file.source) {
		hit = { source: file.source, byPos: new Map() };
		habitCache.set(file.path, hit);
	}
	let habit = hit.byPos.get(item.pos);
	if (habit === undefined) {
		habit = isHabit(file.source, item.pos, file.index.keywords);
		hit.byPos.set(item.pos, habit);
	}
	return habit;
}

/** Appointments per file, re-read only when the file changes. */
const appointmentCache = new Map<string, { source: string; found: Map<number, Appointment[]> }>();
export function appointmentsOf(path: string, source: string): Map<number, Appointment[]> {
	const hit = appointmentCache.get(path);
	if (hit && hit.source === source) return hit.found;
	const found = appointmentsIn(source);
	appointmentCache.set(path, { source, found });
	return found;
}

/** A day an appointment falls on, with its time there (none on a range's later days). */
export interface AppointmentDay {
	date: string;
	time: string | null;
	endTime: string | null;
}

/** The days from `start` to `end` an entry's appointments fall on, as org's agenda places them. */
function appointmentDays(
	list: readonly Appointment[],
	title: string,
	start: string,
	end: string,
	today: string,
): AppointmentDay[] {
	const out: AppointmentDay[] = [];
	for (const { timestamp: ts, until, float } of list) {
		// A diary-float (every third Friday): each day it falls on, as org's agenda shows it.
		if (float) {
			const at = ts.time ? ts : headingTime(title);
			for (const date of floatDates(float, start, end))
				out.push({ date, time: at?.time ?? null, endTime: at?.endTime ?? null });
			continue;
		}
		if (until) {
			const from = ts.date > start ? ts.date : start;
			for (let d = from; d <= end && d <= until; d = addDays(d, 1))
				out.push({ date: d, time: d === ts.date ? ts.time : null, endTime: null });
			continue;
		}
		for (const date of timestampDates(ts, start, end))
			if (date >= today || date === ts.date) out.push({ date, time: ts.time, endTime: ts.endTime });
	}
	return out;
}

const dayKey = (d: AppointmentDay) => `${d.date} ${d.time?.padStart(5, '0') ?? '99:99'}`;

/** The first of an item's appointments from `start` to `end`, or null. */
export function appointmentOn(
	vault: Vault,
	item: Pick<AgendaItem, 'file' | 'pos' | 'title'>,
	start: string,
	end: string,
	today: string,
): AppointmentDay | null {
	const file = vault.file(item.file);
	const list = file && appointmentsOf(file.path, file.source).get(item.pos);
	if (!list) return null;
	const days = appointmentDays(list, item.title, start, end, today);
	return days.sort((a, b) => dayKey(a).localeCompare(dayKey(b)))[0] ?? null;
}

/**
 * The groups with the appointments of today and the next days in their place:
 * headings with a time in their text rather than a SCHEDULED or DEADLINE.
 */
export function withAppointments(
	vault: Vault,
	groups: AgendaGroups,
	today: string,
	horizon = 7,
	keep: (item: AgendaItem) => boolean = () => true,
): AgendaGroups {
	const key = (i: AgendaItem) => `${i.file}\u0000${i.pos}`;
	const placed = new Set([...groups.overdue, ...groups.today, ...groups.upcoming].map(key));
	const found = new Map<string, { item: AgendaItem; at: string }>();
	const end = addDays(today, horizon);
	for (const { date, items } of agendaDays(vault, today, end, today, keep))
		for (const item of items) {
			const k = key(item);
			if (placed.has(k) || found.has(k)) continue;
			const on = appointmentOn(vault, item, date, date, today);
			if (on) found.set(k, { item, at: dayKey(on) });
		}
	if (!found.size) return groups;
	const all = [...found.values()];
	const at = (i: AgendaItem) => {
		const own = found.get(key(i));
		if (own) return own.at;
		const ts = agendaStamp(i, today)?.ts;
		return dayKey({ date: ts?.date ?? '', time: ts?.time ?? null, endTime: null });
	};
	const merge = (list: AgendaItem[], more: { item: AgendaItem }[]) =>
		more.length
			? [...list, ...more.map((m) => m.item)].sort((a, b) => at(a).localeCompare(at(b)))
			: list;
	return {
		...groups,
		today: merge(
			groups.today,
			all.filter((f) => f.at.startsWith(today)),
		),
		upcoming: merge(
			groups.upcoming,
			all.filter((f) => !f.at.startsWith(today)),
		),
		later: groups.later.filter((i) => !found.has(key(i))),
		unscheduled: groups.unscheduled.filter((i) => !found.has(key(i))),
	};
}

/**
 * org's agenda over a run of days (`start` to `end`): each day's open items
 * scheduled or due then (repeating ones on every day they recur, from today
 * on; habits on today only) and its appointments (active timestamps in an
 * entry, ranges on every day they span), timed ones first in time order;
 * today also carries what's overdue.
 */
export function agendaDays(
	vault: Vault,
	start: string,
	end: string,
	today: string,
	keep: (item: AgendaItem) => boolean = () => true,
): AgendaDay[] {
	const days: { date: string; items: { item: AgendaItem; time: string }[] }[] = [];
	for (let d = start; d <= end; d = addDays(d, 1)) days.push({ date: d, items: [] });
	const byDate = new Map(days.map((d) => [d.date, d]));
	const placed = new Map<AgendaItem | string, Set<string>>();
	const place = (item: AgendaItem, date: string, time: string | null) => {
		const key = `${item.file}\u0000${item.pos}`;
		const seen = placed.get(key) ?? new Set<string>();
		placed.set(key, seen);
		if (seen.has(date)) return false;
		seen.add(date);
		byDate.get(date)?.items.push({ item, time: time?.padStart(5, '0') ?? '99:99' });
		return true;
	};
	for (const item of vault.agenda()) {
		if (!keep(item) || vault.isDone(item.todo, item.file)) continue;
		// Habits show on today only, however late (org-habit-show-habits-only-for-today).
		if (item.scheduled && itemIsHabit(vault, item)) {
			if (item.scheduled.active && item.scheduled.date <= today)
				place(item, today, item.scheduled.time);
			continue;
		}
		let onToday = false;
		for (const ts of [item.scheduled, item.deadline]) {
			if (!ts?.active) continue;
			for (const date of timestampDates(ts, start, end)) {
				// Before today, a repeat is only where it's written: missed repeats aren't entries.
				if (date < today && date !== ts.date) continue;
				if (place(item, date, ts.time) && date === today) onToday = true;
			}
		}
		const late = [item.scheduled, item.deadline].some((ts) => ts && ts.date < today);
		if (byDate.has(today) && late && !onToday) place(item, today, null);
	}
	// Appointments: active timestamps in entries' text.
	for (const file of vault.files.values()) {
		if (file.index.excluded) continue;
		const found = appointmentsOf(file.path, file.source);
		if (!found.size) continue;
		for (const h of file.index.headlines) {
			const list = found.get(h.pos);
			if (!list || agendaSkips(h)) continue;
			const item: AgendaItem = {
				...h,
				file: file.path,
				node: (h.ownerId && vault.nodes.get(h.ownerId)) || null,
			};
			if (!keep(item) || vault.isDone(item.todo, item.file)) continue;
			for (const { date, time } of appointmentDays(list, item.title, start, end, today))
				place(item, date, time);
		}
	}
	return days.map((d) => ({
		date: d.date,
		items: d.items
			.sort(
				(a, b) =>
					a.time.localeCompare(b.time) ||
					PRIORITY_ORDER(a.item.priority) - PRIORITY_ORDER(b.item.priority),
			)
			.map((x) => x.item),
	}));
}

/** org's week agenda: seven days from `start` (see {@link agendaDays}). */
export function weekAgenda(
	vault: Vault,
	start: string,
	today: string,
	keep: (item: AgendaItem) => boolean = () => true,
): AgendaDay[] {
	return agendaDays(vault, start, addDays(start, 6), today, keep);
}

/** The Monday-started weeks covering a month (`YYYY-MM`): 4 to 6 rows of 7 days. */
export function monthGrid(month: string): { start: string; end: string } {
	const first = `${month}-01`;
	const start = weekStart(first);
	const [y, m] = month.split('-').map(Number) as [number, number];
	const last = addDays(
		`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`,
		-1,
	);
	const end = addDays(weekStart(last), 6);
	return { start, end };
}

// ---------------------------------------------------------------- stuck projects

/** org's `org-stuck-projects`, its four parts. */
export interface StuckSettings {
	/** Which headings are projects: an org match string. */
	match: string;
	/** A project with an entry under it in one of these states isn't stuck. */
	keywords: string[];
	/** …or with a heading under it carrying one of these tags. */
	tags: string[];
	/** …or whose text (below its heading) matches this regular expression. */
	regexp: string;
}

/** org's default `org-stuck-projects`. */
export const DEFAULT_STUCK: StuckSettings = {
	match: '+LEVEL=2/-DONE',
	keywords: ['TODO', 'NEXT', 'NEXTACTION'],
	tags: [],
	regexp: '',
};

/** A vault's saved definition, with org's defaults for any part it lacks. */
export function stuckSettingsOf(saved: Partial<StuckSettings> | undefined): StuckSettings {
	return { ...DEFAULT_STUCK, ...saved };
}

/**
 * org's stuck projects (`C-c a #`): headings matching the project match
 * string with nothing under them in a next-action state. Throws when the
 * match string doesn't parse.
 */
export function stuckProjects(
	vault: Vault,
	settings: StuckSettings,
	now: { date: string; time: string },
): AgendaItem[] {
	const matcher = parseMatch(settings.match);
	const next = new Set(settings.keywords);
	const tags = new Set(settings.tags);
	let re: RegExp | null = null;
	try {
		re = settings.regexp.trim() ? new RegExp(settings.regexp, 'm') : null;
	} catch {
		throw new Error(`the text pattern “${settings.regexp}” isn't a valid regular expression`);
	}
	const out: AgendaItem[] = [];
	for (const file of vault.files.values()) {
		if (file.index.excluded) continue;
		const hs = file.index.headlines;
		hs.forEach((h, i) => {
			if (agendaSkips(h)) return;
			const ok = matches(
				matcher,
				{ ...h, file: file.path },
				{
					now,
					isDone: (k) => vault.isDone(k, file.path),
					properties: () => getProperties(file.source, h.pos, file.index.keywords),
				},
			);
			if (!ok) return;
			let j = i + 1;
			for (; j < hs.length && hs[j]!.level > h.level; j += 1) {
				const sub = hs[j]!;
				if (sub.todo && next.has(sub.todo)) return;
				// The tag written on that heading (not inherited from the project).
				if (tags.size && ownTags(file.source, sub.pos).some((t) => tags.has(t))) return;
			}
			if (re) {
				const end = hs[j]?.pos ?? file.source.length;
				const below = file.source.slice(file.source.indexOf('\n', h.pos) + 1, end);
				if (h.pos < end && re.test(below)) return;
			}
			out.push({ ...h, file: file.path, node: (h.ownerId && vault.nodes.get(h.ownerId)) || null });
		});
	}
	return out;
}

/** Tags written on the heading line at `pos` (`:a:b:` at its end). */
function ownTags(source: string, pos: number): string[] {
	const eol = source.indexOf('\n', pos);
	const line = source.slice(pos, eol === -1 ? undefined : eol);
	const m = /[ \t](:[\w@#%:]+:)[ \t]*$/.exec(line);
	return m ? m[1]!.split(':').filter(Boolean) : [];
}

// ---------------------------------------------------------------- filters

/** Agenda filters, following org-agenda's tag, category, regexp and top-headline filters. */
export interface AgendaFilter {
	/** tag → true to require it, false to exclude it (org's `+tag` / `-tag`). */
	tags: Record<string, boolean>;
	states: string[];
	priorities: string[];
	categories: string[];
	/** Case-insensitive regexp over title, outline path and note title (org's `=` filter). */
	text: string;
	/** An org match string, e.g. `+work-boss/!NEXT` (org's tag/property search). */
	match: string;
	/** Only items under this level-1 heading (org's `^` filter). */
	top: { file: string; pos: number; title: string } | null;
}

export const emptyFilter = (): AgendaFilter => ({
	tags: {},
	states: [],
	priorities: [],
	categories: [],
	text: '',
	match: '',
	top: null,
});

export function activeFilters(f: AgendaFilter): number {
	return (
		Object.keys(f.tags).length +
		f.states.length +
		f.priorities.length +
		f.categories.length +
		(f.text.trim() ? 1 : 0) +
		(f.match.trim() ? 1 : 0) +
		(f.top ? 1 : 0)
	);
}

/**
 * Build a predicate from a filter. Throws `MatchSyntaxError` (with a
 * readable message) for a bad match string, and `SyntaxError` for a bad
 * text regexp.
 */
export function compileFilter(
	f: AgendaFilter,
	vault: Vault,
	now: { date: string; time: string },
): (item: AgendaItem) => boolean {
	const matcher = f.match.trim() ? parseMatch(f.match) : null;
	const re = f.text.trim() ? new RegExp(f.text.trim(), 'i') : null;
	const include = Object.entries(f.tags)
		.filter(([, v]) => v)
		.map(([t]) => t);
	const exclude = Object.entries(f.tags)
		.filter(([, v]) => !v)
		.map(([t]) => t);
	return (item) => {
		if (include.some((t) => !item.tags.includes(t))) return false;
		if (exclude.some((t) => item.tags.includes(t))) return false;
		if (f.states.length && !f.states.includes(item.todo ?? '')) return false;
		if (f.priorities.length && !f.priorities.includes(item.priority ?? 'B')) return false;
		if (f.categories.length && !f.categories.includes(item.category)) return false;
		if (f.top && (item.file !== f.top.file || item.topPos !== f.top.pos)) return false;
		if (re) {
			const where = vault.fileNode(item.file)?.title ?? item.file;
			if (!re.test([item.title, ...item.olp, where].join(' '))) return false;
		}
		if (matcher) {
			const file = vault.file(item.file);
			const ok = matches(
				matcher,
				{ ...item, file: item.file },
				{
					now,
					isDone: (k) => vault.isDone(k, item.file),
					properties: () => (file ? getProperties(file.source, item.pos, file.index.keywords) : {}),
				},
			);
			if (!ok) return false;
		}
		return true;
	};
}

/** Filters as a URL query (`#/agenda?…`), so a filtered agenda can be bookmarked. */
export function encodeFilter(f: AgendaFilter): string {
	const q = new URLSearchParams();
	for (const [t, v] of Object.entries(f.tags)) q.append('tag', `${v ? '+' : '-'}${t}`);
	for (const s of f.states) q.append('state', s);
	for (const p of f.priorities) q.append('prio', p);
	for (const c of f.categories) q.append('cat', c);
	if (f.text.trim()) q.set('q', f.text.trim());
	if (f.match.trim()) q.set('match', f.match.trim());
	if (f.top) q.set('top', `${f.top.pos}:${f.top.file}`);
	return q.toString();
}

export function decodeFilter(query: string, vault?: Vault): AgendaFilter {
	const q = new URLSearchParams(query);
	const f = emptyFilter();
	for (const t of q.getAll('tag')) {
		const neg = t.startsWith('-');
		const name = t.replace(/^[+-]/, '');
		if (name) f.tags[name] = !neg;
	}
	f.states = q.getAll('state');
	f.priorities = q.getAll('prio');
	f.categories = q.getAll('cat');
	f.text = q.get('q') ?? '';
	f.match = q.get('match') ?? '';
	const top = /^(\d+):(.+)$/.exec(q.get('top') ?? '');
	if (top) {
		const pos = Number(top[1]);
		const file = top[2]!;
		const title = vault?.file(file)?.index.headlines.find((h) => h.pos === pos)?.title ?? file;
		f.top = { file, pos, title };
	}
	return f;
}
