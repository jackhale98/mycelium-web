import { describe, expect, it } from 'vitest';
import { toggleCheckbox } from '../checkbox';
import { at } from './helpers';

describe('checkboxes', () => {
	it('toggles one mark', () => {
		const src = '- [ ] one\n- [X] two\n';
		expect(toggleCheckbox(src, 0).text).toBe('- [X] one\n- [X] two\n');
		expect(toggleCheckbox(src, at(src, 'two')).text).toBe('- [ ] one\n- [ ] two\n');
	});

	it('updates cookies on the owning headline', () => {
		const src = '* Tasks [1/3] [33%]\n- [X] a\n- [ ] b\n- [ ] c\n';
		expect(toggleCheckbox(src, at(src, '- [ ] b')).text).toBe(
			'* Tasks [2/3] [66%]\n- [X] a\n- [X] b\n- [ ] c\n',
		);
	});

	it('fixes parent boxes and nested cookies', () => {
		const src = '- [ ] parent [0/2]\n  - [ ] x\n  - [ ] y\n';
		const one = toggleCheckbox(src, at(src, '- [ ] x')).text;
		expect(one).toBe('- [-] parent [1/2]\n  - [X] x\n  - [ ] y\n');
		const two = toggleCheckbox(one, at(one, '- [ ] y')).text;
		expect(two).toBe('- [X] parent [2/2]\n  - [X] x\n  - [X] y\n');
	});

	it('leaves unrelated cookies alone', () => {
		const src = '* Other [0/0]\n* Tasks [0/1]\n- [ ] a\n';
		expect(toggleCheckbox(src, at(src, '- [ ]')).text).toBe(
			'* Other [0/0]\n* Tasks [1/1]\n- [X] a\n',
		);
	});

	it('ignores lines without a box', () => {
		expect(toggleCheckbox('- plain\n', 0).steps).toEqual([]);
	});

	it('counts the top items of every list in the entry on its headline', () => {
		const src =
			'* Trip [0/2]\nIntro\n\n\n- [ ] a\n  - [ ] part of a\n- [ ] b\n\n\n- [ ] c\nText\n- [ ] d\n';
		expect(toggleCheckbox(src, at(src, '- [ ] c')).text).toContain('* Trip [1/4]\n');
		const code = '* A [0/1]\n#+begin_example\n- [ ] no\n#+end_example\n- [ ] yes\n';
		expect(toggleCheckbox(code, at(code, '- [ ] yes')).text).toContain('* A [1/1]\n');
	});

	it('leaves the cookie to the sub-tasks with COOKIE_DATA: todo', () => {
		const src =
			'* A [1/2]\n:PROPERTIES:\n:COOKIE_DATA: todo recursive\n:END:\n- [ ] x\n** DONE b\n** TODO c\n';
		expect(toggleCheckbox(src, at(src, '- [ ]')).text).toBe(src.replace('[ ] x', '[X] x'));
	});
});
