import { describe, expect, it } from 'vitest';
import { makeTimestamp } from '$lib/org';
import { keepLength } from './keep-length';

const stamp = (date: string, time?: string, endTime?: string) =>
	makeTimestamp({ date, time: time ?? null, endTime: endTime ?? null, active: true });

describe('keepLength', () => {
	const meeting = stamp('2026-12-22', '10:00', '11:30');
	it('keeps the end when only the day changes', () => {
		expect(keepLength(stamp('2026-12-23', '10:00'), meeting).raw).toBe(
			'<2026-12-23 Wed 10:00-11:30>',
		);
	});
	it('moves the end with the start', () => {
		expect(keepLength(stamp('2026-12-22', '14:00'), meeting).raw).toBe(
			'<2026-12-22 Tue 14:00-15:30>',
		);
	});
	it('drops an end that would pass midnight', () => {
		expect(keepLength(stamp('2026-12-22', '23:00'), meeting).endTime).toBeNull();
	});
	it('leaves a date alone, an end of its own, and a time that had none', () => {
		expect(keepLength(stamp('2026-12-23'), meeting).time).toBeNull();
		expect(keepLength(stamp('2026-12-23', '10:00', '10:15'), meeting).endTime).toBe('10:15');
		expect(
			keepLength(stamp('2026-12-23', '10:00'), stamp('2026-12-22', '10:00')).endTime,
		).toBeNull();
	});
});
