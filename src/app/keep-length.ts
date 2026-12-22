import { withTimestamp, type OrgTimestamp } from '$lib/org';
import { fromMinutes, toMinutes } from './planner';

/**
 * A new time that lasts as long as the one it replaces: `10:00-11:30` moved to
 * another day keeps its end, and moved to 14:00 ends at 15:30. A new time with
 * its own end, or a date alone, stays as it is.
 */
export function keepLength(
	ts: OrgTimestamp,
	before: OrgTimestamp | null | undefined,
): OrgTimestamp {
	if (!ts.time || ts.endTime || !before?.time || !before.endTime) return ts;
	const start = toMinutes(ts.time);
	const was = toMinutes(before.time);
	if (start === was) return withTimestamp(ts, { endTime: before.endTime });
	const length = toMinutes(before.endTime) - was;
	// An end past midnight can't be written in one timestamp.
	if (length <= 0 || start + length >= 24 * 60) return ts;
	return withTimestamp(ts, { endTime: fromMinutes(start + length) });
}
