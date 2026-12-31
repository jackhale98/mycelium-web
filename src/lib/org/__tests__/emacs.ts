import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Whether there's an Emacs here to compare with. */
export const hasEmacs = (() => {
	try {
		execFileSync('emacs', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

/**
 * Call `each`, a Lisp function of one JSON value, on every input in one batch
 * Emacs, and give back what it returns.
 */
export function askEmacs<T, R = string>(inputs: readonly T[], setup: string, each: string): R[] {
	const dir = mkdtempSync(join(tmpdir(), 'emacs-'));
	const file = (name: string) => JSON.stringify(join(dir, name));
	try {
		writeFileSync(join(dir, 'in.json'), JSON.stringify(inputs));
		writeFileSync(
			join(dir, 'run.el'),
			`(require 'org) (require 'org-table) (require 'calc) (require 'calc-ext) (require 'json)
(setq calc-display-working-message nil org-element-use-cache nil inhibit-message t)
${setup}
(let* ((json-array-type 'list) (cases (json-read-file ${file('in.json')}))
       (out (vconcat (mapcar ${each} cases))) (coding-system-for-write 'utf-8))
  (with-temp-file ${file('out.json')} (insert (json-encode out))))
`,
		);
		execFileSync('emacs', ['--batch', '-Q', '-l', join(dir, 'run.el')], {
			stdio: 'ignore',
			timeout: 50_000,
			env: { ...process.env, LC_ALL: 'C.UTF-8' },
		});
		return JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8')) as R[];
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** Repeatable random numbers. */
export function random(seed: number) {
	let s = seed;
	return (n: number) => {
		s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
		return (s >> 8) % n;
	};
}
