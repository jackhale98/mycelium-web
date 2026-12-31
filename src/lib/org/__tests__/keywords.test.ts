import { describe, expect, it } from 'vitest';
import {
	fileTodoKeywords,
	getFileKeyword,
	getFiletags,
	setFileKeyword,
	setFiletags,
} from '../keywords';
import { indexFileTree } from '../roam';
import { scanFile } from '../scan';
import { apply } from './helpers';

describe('file keywords', () => {
	it('reads keywords outside blocks only', () => {
		const src = '#+begin_example\n#+title: Fake\n#+end_example\n#+TITLE: Real\n';
		expect(getFileKeyword(src, 'title')).toBe('Real');
	});

	it('updates in place', () => {
		const src = ':PROPERTIES:\n:ID: x\n:END:\n#+title:   Old\n';
		expect(apply(src, setFileKeyword(src, 'TITLE', 'New'))).toBe(
			':PROPERTIES:\n:ID: x\n:END:\n#+title:   New\n',
		);
	});

	it('inserts into the metadata block using the file casing', () => {
		const src = ':PROPERTIES:\n:ID: x\n:END:\n#+title: T\n\n* H\n';
		expect(apply(src, setFileKeyword(src, 'FILETAGS', ':a:'))).toBe(
			':PROPERTIES:\n:ID: x\n:END:\n#+title: T\n#+filetags: :a:\n\n* H\n',
		);
	});

	it('reads and writes file tags', () => {
		expect(getFiletags('#+FILETAGS: :a:b:\n')).toEqual(['a', 'b']);
		expect(getFiletags('#+filetags: a b\n')).toEqual(['a', 'b']);
		const src = '#+TITLE: T\n#+FILETAGS: :a:\n';
		expect(apply(src, setFiletags(src, ['a', 'b']))).toBe('#+TITLE: T\n#+FILETAGS: :a:b:\n');
		expect(apply(src, setFiletags(src, []))).toBe('#+TITLE: T\n');
	});

	it('adds up several filetags lines, and each keeps its own', () => {
		const two = '#+filetags: :a:b:\n#+title: T\n#+FILETAGS: c d\n* H\n';
		expect(getFiletags(two)).toEqual(['a', 'b', 'c', 'd']);
		const set = (tags: string[]) => apply(two, setFiletags(two, tags));
		expect(set(['a', 'b', 'c', 'd'])).toBe(two);
		expect(set(['a', 'b', 'c', 'd', 'e'])).toBe(two.replace(':a:b:', ':a:b:e:'));
		expect(set(['a', 'b', 'd'])).toBe(two.replace('c d', ':d:'));
		expect(set(['a'])).toBe('#+filetags: :a:\n#+title: T\n* H\n');
		expect(set([])).toBe('#+title: T\n* H\n');
		for (const at of [scanFile('t.org', two), indexFileTree('t.org', two)])
			expect(at.filetags).toEqual(['a', 'b', 'c', 'd']);
	});

	it('parses per-file TODO sequences', () => {
		expect(fileTodoKeywords('#+TODO: TODO(t) NEXT(n) | DONE(d!) CANCELLED(c@)\n')).toEqual({
			todoKeywords: ['TODO', 'NEXT'],
			doneKeywords: ['DONE', 'CANCELLED'],
			log: { DONE: { enter: true, leave: false }, CANCELLED: { enter: true, leave: false } },
		});
		expect(fileTodoKeywords('#+SEQ_TODO: OPEN CLOSED\n')).toEqual({
			todoKeywords: ['OPEN'],
			doneKeywords: ['CLOSED'],
		});
		expect(fileTodoKeywords('#+title: none\n')).toBeNull();
	});
});
