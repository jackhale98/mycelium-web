/// One thing at a time on a vault. Saving, committing, pulling and syncing
/// each read something, wait, and write it back, so two at once can undo each
/// other. Web Locks keep that true across tabs; without them (older browsers,
/// plain http) it holds within this tab.

const queues = new Map<string, Promise<unknown>>();

/** Run `task` once everything started earlier under the same `name` has finished. */
export function exclusive<T>(name: string, task: () => Promise<T>): Promise<T> {
	const locks = globalThis.navigator?.locks as LockManager | undefined;
	const run = (queues.get(name) ?? Promise.resolve()).then(() =>
		locks ? (locks.request(`mycelium:${name}`, task) as Promise<T>) : task(),
	);
	const settled = run.then(
		() => undefined,
		() => undefined,
	);
	queues.set(name, settled);
	void settled.then(() => {
		if (queues.get(name) === settled) queues.delete(name);
	});
	return run;
}
