import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYWORD_CONFIG } from '$lib/org';
import { Vault } from '$lib/vault/vault';
import {
	agendaDays,
	agendaStamp,
	compileFilter,
	DEFAULT_STUCK,
	emptyFilter,
	groupAgenda,
	monthGrid,
	stuckProjects,
	stuckSettingsOf,
	timedStamp,
	weekAgenda,
	weekStart,
	withAppointments,
} from './agenda';
import { dayPlan } from './planner';

const vault = Vault.fromSources(
	{
		'tasks.org': [
			'* TODO Weekly review',
			'SCHEDULED: <2026-09-04 Fri 16:00 +1w>',
			'* TODO Dentist',
			'SCHEDULED: <2026-10-27 Tue 09:30>',
			'* TODO Tax return',
			'DEADLINE: <2026-10-20 Tue>',
			'* DONE Old thing',
			'SCHEDULED: <2026-10-28 Wed>',
			'* TODO Early call',
			'SCHEDULED: <2026-10-28 Wed 08:00>',
			'* TODO Lunch',
			'SCHEDULED: <2026-10-28 Wed 12:00>',
			'* TODO Stretch',
			'SCHEDULED: <2026-10-20 Tue .+1d>',
			':PROPERTIES:',
			':STYLE: habit',
			':END:',
			'* TODO Standup',
			'SCHEDULED: <2026-10-26 Mon 09:00 +1d>',
			'',
		].join('\n'),
	},
	DEFAULT_KEYWORD_CONFIG,
);

describe('weekAgenda', () => {
	it('starts weeks on Monday', () => {
		expect(weekStart('2026-10-28')).toBe('2026-10-26');
		expect(weekStart('2026-10-26')).toBe('2026-10-26');
		expect(weekStart('2026-11-01')).toBe('2026-10-26');
	});

	it('puts items on their days, repeats included, timed first; overdue carried to today', () => {
		const days = weekAgenda(vault, '2026-10-26', '2026-10-28');
		const titles = Object.fromEntries(days.map((d) => [d.date, d.items.map((i) => i.title)]));
		expect(titles).toEqual({
			'2026-10-26': ['Standup'],
			// A daily repeat shows where it's written, not on past days it was missed.
			'2026-10-27': ['Dentist'],
			// As org shows "Sched. 2x" and missed deadlines: on today, after the timed items.
			// The habit only today.
			'2026-10-28': [
				'Early call',
				'Standup',
				'Lunch',
				'Weekly review',
				'Dentist',
				'Tax return',
				'Stretch',
			],
			'2026-10-29': ['Standup'],
			'2026-10-30': ['Standup', 'Weekly review'],
			'2026-10-31': ['Standup'],
			'2026-11-01': ['Standup'],
		});
	});
});

describe('stuckProjects', () => {
	const projects = Vault.fromSources(
		{
			'work.org': [
				'* Projects',
				'** Website redesign',
				'*** NEXT Draft the sitemap',
				'** Garden shed',
				'*** WAITING Quote from builder',
				'*** Some notes',
				'** DONE Old launch',
				'** Tax prep :project:',
				'',
			].join('\n'),
		},
		{ ...DEFAULT_KEYWORD_CONFIG, todoKeywords: ['TODO', 'NEXT', 'WAITING'] },
	);
	const now = { date: '2026-10-28', time: '09:00' };

	it("finds org's default projects with no next action under them", () => {
		expect(stuckProjects(projects, DEFAULT_STUCK, now).map((p) => p.title)).toEqual([
			'Garden shed',
			'Tax prep',
		]);
	});

	it('follows a different project definition and next-action keywords', () => {
		expect(
			stuckProjects(projects, stuckSettingsOf({ match: '+project', keywords: ['NEXT'] }), now).map(
				(p) => p.title,
			),
		).toEqual(['Tax prep']);
		expect(
			stuckProjects(projects, stuckSettingsOf({ keywords: ['NEXT', 'WAITING'] }), now).map(
				(p) => p.title,
			),
		).toEqual(['Tax prep']);
	});

	it('is not stuck with a tagged heading or matching text under it, as org allows', () => {
		const more = Vault.fromSources(
			{
				'p.org': [
					'* Areas',
					'** Kitchen remodel :home:',
					'*** Ideas :someday:',
					'** Learn Rust',
					'Reading the book; see https://doc.rust-lang.org',
					'** Travel',
					'',
				].join('\n'),
			},
			DEFAULT_KEYWORD_CONFIG,
		);
		const titles = (s: Partial<typeof DEFAULT_STUCK>) =>
			stuckProjects(more, stuckSettingsOf(s), now).map((p) => p.title);
		expect(titles({})).toEqual(['Kitchen remodel', 'Learn Rust', 'Travel']);
		// A :someday: heading under it: parked, not stuck. (Tags it only inherits don't count.)
		expect(titles({ tags: ['someday'] })).toEqual(['Learn Rust', 'Travel']);
		expect(titles({ tags: ['home'] })).toEqual(['Kitchen remodel', 'Learn Rust', 'Travel']);
		expect(titles({ regexp: 'https?://' })).toEqual(['Kitchen remodel', 'Travel']);
		expect(() => titles({ regexp: '(' })).toThrow(/isn't a valid regular expression/);
	});
});

describe('agendaDays', () => {
	const v = Vault.fromSources(
		{
			'cal.org': [
				'* Team lunch <2026-10-29 Thu 12:30>',
				'* Conference',
				'<2026-10-30 Fri>--<2026-11-02 Mon>',
				'* TODO Report',
				'DEADLINE: <2026-10-30 Fri 17:00>',
				'',
			].join('\n'),
		},
		DEFAULT_KEYWORD_CONFIG,
	);
	it('shows appointments, ranges on every day, timed first', () => {
		const days = agendaDays(v, '2026-10-28', '2026-11-03', '2026-10-28');
		const titles = Object.fromEntries(days.map((d) => [d.date, d.items.map((i) => i.title)]));
		expect(titles).toEqual({
			'2026-10-28': [],
			'2026-10-29': ['Team lunch <2026-10-29 Thu 12:30>'],
			'2026-10-30': ['Report', 'Conference'],
			'2026-10-31': ['Conference'],
			'2026-11-01': ['Conference'],
			'2026-11-02': ['Conference'],
			'2026-11-03': [],
		});
	});
	it('covers a month in whole Monday-started weeks', () => {
		expect(monthGrid('2026-10')).toEqual({ start: '2026-09-28', end: '2026-11-01' });
		expect(monthGrid('2026-02')).toEqual({ start: '2026-01-26', end: '2026-03-01' });
		expect(monthGrid('2026-12')).toEqual({ start: '2026-11-30', end: '2027-01-03' });
	});
});

describe('diary-float entries (every third Friday)', () => {
	it('show on each day they fall on, with the time from the heading', () => {
		const v = Vault.fromSources(
			{
				'club.org':
					'* TODO 19:00 Book club\n<%%(diary-float t 5 3)>\n* TODO Tidy up\nSCHEDULED: <2026-11-20 Fri 20:00>\n',
			},
			DEFAULT_KEYWORD_CONFIG,
		);
		const days = agendaDays(v, '2026-11-16', '2026-12-31', '2026-11-16');
		const on = days.filter((d) => d.items.length).map((d) => d.date);
		expect(on).toEqual(['2026-11-20', '2026-12-18']);
		// Its 19:00 (from the heading) puts it before an 8 pm task that day.
		expect(days.find((d) => d.date === '2026-11-20')!.items.map((i) => i.title)).toEqual([
			'19:00 Book club',
			'Tidy up',
		]);
	});
});

describe('an item with two dates', () => {
	const today = '2026-12-22';
	const two = Vault.fromSources({
		'a.org': [
			'* TODO Start today, due later',
			'SCHEDULED: <2026-12-22 Tue 15:00> DEADLINE: <2027-02-01 Mon>',
			'* TODO Started, due later',
			'SCHEDULED: <2026-12-21 Mon> DEADLINE: <2027-02-01 Mon>',
			'* TODO Started, due today',
			'SCHEDULED: <2026-12-20 Sun> DEADLINE: <2026-12-22 Tue>',
			'* TODO Start today, was due',
			'SCHEDULED: <2026-12-22 Tue> DEADLINE: <2026-12-19 Sat>',
			'* TODO Start later, due soon',
			'SCHEDULED: <2027-01-10 Sun> DEADLINE: <2026-12-24 Thu>',
			'* TODO Start soon, due later',
			'SCHEDULED: <2026-12-23 Wed> DEADLINE: <2027-02-01 Mon>',
			'* TODO Both today',
			'SCHEDULED: <2026-12-22 Tue 09:00> DEADLINE: <2026-12-22 Tue>',
			'',
		].join('\n'),
	});
	const item = (title: string) => two.agenda().find((i) => i.title === title)!;

	it('is filed by the one that counts, a reached deadline first', () => {
		const g = groupAgenda(two, today);
		const titles = (list: { title: string }[]) => list.map((i) => i.title);
		expect(titles(g.overdue)).toEqual(['Start today, was due', 'Started, due later']);
		expect(titles(g.today)).toEqual(['Both today', 'Start today, due later', 'Started, due today']);
		expect(titles(g.upcoming)).toEqual(['Start soon, due later', 'Start later, due soon']);
		expect(g.later).toEqual([]);
	});

	it('shows the date that put it there', () => {
		const shown = (title: string, day?: string) => {
			const s = agendaStamp(item(title), today, day)!;
			return `${s.kind} ${s.ts.date}`;
		};
		expect(shown('Start today, due later')).toBe('SCHEDULED 2026-12-22');
		expect(shown('Started, due later')).toBe('SCHEDULED 2026-12-21');
		expect(shown('Started, due today')).toBe('DEADLINE 2026-12-22');
		expect(shown('Start today, was due')).toBe('DEADLINE 2026-12-19');
		expect(shown('Start later, due soon')).toBe('DEADLINE 2026-12-24');
		// In another day's list, the one on that day.
		expect(shown('Start today, due later', '2027-02-01')).toBe('DEADLINE 2027-02-01');
		expect(timedStamp(item('Both today'), today)?.time).toBe('09:00');
		expect(timedStamp(item('Start today, was due'), today)).toBeNull();
	});

	it('is carried to today once it has started, whenever it is due', () => {
		const [day] = agendaDays(two, today, today, today);
		expect(day!.items.map((i) => i.title)).toContain('Started, due later');
		expect(day!.items).toHaveLength(5);
	});
});

describe('late habits', () => {
	const today = '2026-12-22';
	const habit = (title: string, stamp: string) =>
		`* TODO ${title}\nSCHEDULED: ${stamp}\n:PROPERTIES:\n:STYLE: habit\n:END:\n`;
	const v = Vault.fromSources({
		'h.org':
			habit('Run', '<2026-12-21 Mon .+2d>') +
			habit('Read', '<2026-12-19 Sat 08:00 .+1d/3d>') +
			habit('Swim', '<2026-12-23 Wed .+2d>'),
	});

	it('stay on today, however their repeat falls, and only there', () => {
		const days = agendaDays(v, '2026-12-20', '2026-12-24', today);
		expect(days.map((d) => d.items.map((i) => i.title))).toEqual([[], [], ['Read', 'Run'], [], []]);
	});
	it('are in the day plan, to be given a time', () => {
		const plan = dayPlan(v, today, today);
		const seen = [...plan.unplanned, ...plan.blocks.map((b) => b.item)].map((i) => i.title);
		expect(seen.sort()).toEqual(['Read', 'Run']);
	});
});

describe('COMMENT and archived trees', () => {
	it('are left out of appointments, the planner and stuck projects too', () => {
		const v = Vault.fromSources({
			'a.org': [
				'* COMMENT Ideas <2026-12-22 Tue 10:00>',
				'** TODO Sub',
				'<2026-12-22 Tue 11:00>',
				'* Old :ARCHIVE:',
				'** Project',
				'SCHEDULED: <2026-12-22 Tue>',
				'',
			].join('\n'),
		});
		expect(agendaDays(v, '2026-12-22', '2026-12-22', '2026-12-22')[0]!.items).toEqual([]);
		const plan = dayPlan(v, '2026-12-22', '2026-12-22');
		expect([plan.blocks, plan.unplanned, plan.allDay]).toEqual([[], [], []]);
		expect(stuckProjects(v, DEFAULT_STUCK, { date: '2026-12-22', time: '09:00' })).toEqual([]);
	});
});

describe('one long file', () => {
	it('takes time in step with its tasks, not with their square', () => {
		const vaultOf = (n: number) => {
			const task = (i: number) =>
				`* TODO Task ${i}\nSCHEDULED: <2026-12-${10 + (i % 15)} Mon>\n:PROPERTIES:\n:Effort: 0:30\n:END:\nSome text about it.\n`;
			return Vault.fromSources({
				'tasks.org': Array.from({ length: n }, (_, i) => task(i)).join(''),
			});
		};
		const run = (n: number) => {
			const v = vaultOf(n);
			const keep = compileFilter({ ...emptyFilter(), match: 'Effort<*2' }, v, {
				date: '2026-12-22',
				time: '09:00',
			});
			const start = performance.now();
			groupAgenda(v, '2026-12-22', 7, keep);
			dayPlan(v, '2026-12-22', '2026-12-22');
			return performance.now() - start;
		};
		run(100);
		// Took over 15 seconds when each task split the whole file again.
		expect(run(3000)).toBeLessThan(2000);
	});
});

describe('withAppointments (dates in the text, not SCHEDULED or DEADLINE)', () => {
	const today = '2026-12-31';
	const v = Vault.fromSources(
		{
			'day.org': [
				'* TODO Review',
				'SCHEDULED: <2026-12-31 Thu 11:00>',
				'* Reading group',
				'<2026-12-31 Thu 09:30-10:30>',
				'* TODO Trip',
				'<2027-01-02 Sat>--<2027-01-04 Mon>',
				'* TODO Someday',
				'* Far off',
				'<2027-03-01 Mon>',
				'* Both',
				'SCHEDULED: <2026-12-31 Thu>',
				'<2026-12-31 Thu 08:00>',
				'',
			].join('\n'),
		},
		DEFAULT_KEYWORD_CONFIG,
	);
	const plain = groupAgenda(v, today);
	const groups = withAppointments(v, plain, today);
	const titles = (g: { title: string }[]) => g.map((i) => i.title);

	it('puts them on their day, in time order, once', () => {
		expect(titles(groups.today)).toEqual(['Reading group', 'Review', 'Both']);
		expect(titles(groups.upcoming)).toEqual(['Trip']);
	});
	it('takes them out of where they were for want of a date', () => {
		expect(titles(plain.unscheduled)).toContain('Trip');
		expect(titles(groups.unscheduled)).toEqual(['Someday']);
	});
	it('leaves out what the filter does, and what’s past the horizon', () => {
		const kept = withAppointments(v, plain, today, 7, (i) => i.title !== 'Reading group');
		expect(titles(kept.today)).toEqual(['Review', 'Both']);
		expect(titles([...groups.today, ...groups.upcoming, ...groups.later])).not.toContain('Far off');
	});
});
