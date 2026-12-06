/**
 * What's been worked out, by content, so it never changes. At most one of each is on its way, and
 * it's never called off, since whoever asks next wants the same answer.
 */
export class Known<Value> {
  private readonly held = new Map<string, Value>();
  private readonly coming = new Map<string, Promise<Value>>();
  private readonly limit: number;
  private readonly dropped: (value: Value) => void;

  constructor(limit = Infinity, dropped: (value: Value) => void = () => undefined) {
    this.limit = limit;
    this.dropped = dropped;
  }

  /** Counts as using it, so what's on screen is never the oldest. */
  peek(id: string): Value | undefined {
    const value = this.held.get(id);
    if (value === undefined) return undefined;
    this.held.delete(id);
    this.held.set(id, value);
    return value;
  }

  private hold(id: string, value: Value): Value {
    this.held.set(id, value);
    if (this.held.size > this.limit) {
      const [oldest, old] = this.held.entries().next().value as [string, Value];
      this.held.delete(oldest);
      this.dropped(old);
    }
    return value;
  }

  /** What was worked out some other way, in place of anything held. */
  set(id: string, value: Value): void {
    this.held.delete(id);
    this.hold(id, value);
  }

  of(id: string, work: () => Promise<Value>): Promise<Value> {
    const value = this.peek(id);
    if (value !== undefined) return Promise.resolve(value);
    const coming = this.coming.get(id) ?? work().then((done) => this.hold(id, done)).finally(() => this.coming.delete(id));
    this.coming.set(id, coming);
    return coming;
  }
}
