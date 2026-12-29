/** Minimal in-memory stand-in for the @upstash/redis commands we use. */
type Z = Map<string, number>;
export class FakeRedis {
  z = new Map<string, Z>();
  h = new Map<string, Map<string, string>>();
  fail = false;

  private guard() {
    if (this.fail) throw new Error("redis down");
  }
  private zs(k: string) {
    let s = this.z.get(k);
    if (!s) this.z.set(k, (s = new Map()));
    return s;
  }
  private hs(k: string) {
    let s = this.h.get(k);
    if (!s) this.h.set(k, (s = new Map()));
    return s;
  }
  private sorted(k: string) {
    return [...(this.z.get(k) ?? new Map()).entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  }
  async zadd(k: string, ...items: { score: number; member: string }[]) {
    this.guard();
    for (const i of items) this.zs(k).set(i.member, i.score);
    return items.length;
  }
  async zrem(k: string, m: string) {
    this.guard();
    return this.zs(k).delete(m) ? 1 : 0;
  }
  async zscore(k: string, m: string) {
    this.guard();
    return this.z.get(k)?.get(m) ?? null;
  }
  async zcard(k: string) {
    this.guard();
    return this.z.get(k)?.size ?? 0;
  }
  async zrevrank(k: string, m: string) {
    this.guard();
    const i = this.sorted(k).findIndex(([mm]) => mm === m);
    return i < 0 ? null : i;
  }
  async zrange(k: string, start: number, stop: number, _opts?: { rev?: boolean; withScores?: boolean }) {
    this.guard();
    const out: (string | number)[] = [];
    for (const [m, s] of this.sorted(k).slice(start, stop + 1)) out.push(m, s);
    return out;
  }
  async hset(k: string, obj: Record<string, string>) {
    this.guard();
    for (const [f, v] of Object.entries(obj)) this.hs(k).set(f, v);
    return 1;
  }
  async hdel(k: string, f: string) {
    this.guard();
    return this.hs(k).delete(f) ? 1 : 0;
  }
  async hmget(k: string, ...fields: string[]) {
    this.guard();
    const h = this.h.get(k);
    if (!h) return null;
    return Object.fromEntries(fields.map((f) => [f, h.get(f) ?? null]));
  }
  async exists(k: string) {
    this.guard();
    return this.z.has(k) || this.h.has(k) ? 1 : 0;
  }
  async expire() {
    this.guard();
    return 1;
  }
  async del(...keys: string[]) {
    this.guard();
    for (const k of keys) {
      this.z.delete(k);
      this.h.delete(k);
    }
    return keys.length;
  }
  multi() {
    const ops: (() => Promise<unknown>)[] = [];
    const proxy: Record<string, unknown> = {
      exec: async () => {
        this.guard();
        const r = [];
        for (const op of ops) r.push(await op());
        return r;
      },
    };
    for (const name of ["zadd", "zrem", "hset", "hdel", "expire", "del"] as const) {
      proxy[name] = (...args: unknown[]) => {
        ops.push(() => (this[name] as (...a: unknown[]) => Promise<unknown>)(...args));
        return proxy;
      };
    }
    return proxy;
  }
}
