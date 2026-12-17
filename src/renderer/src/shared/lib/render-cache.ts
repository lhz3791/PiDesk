/** LRU for derived display data, never source-of-truth state. A single huge
 * code block should neither evict the whole working set nor be pinned by it. */
export class RenderCache<T> {
	private readonly entries = new Map<string, { value: T; cost: number }>();
	private used = 0;
	constructor(
		private readonly limit: number,
		private readonly budget: number,
	) {}

	clear() {
		this.entries.clear();
		this.used = 0;
	}

	get(key: string): T | undefined {
		const entry = this.entries.get(key);
		if (!entry) return;
		this.entries.delete(key);
		this.entries.set(key, entry);
		return entry.value;
	}

	put(key: string, value: T, cost: number) {
		if (cost > this.budget / 2) return;
		this.used -= this.entries.get(key)?.cost ?? 0;
		this.entries.delete(key);
		this.used += cost;
		this.entries.set(key, { value, cost });
		for (const [oldest, entry] of this.entries) {
			if (this.entries.size <= this.limit && this.used <= this.budget) break;
			this.used -= entry.cost;
			this.entries.delete(oldest);
		}
	}
}
