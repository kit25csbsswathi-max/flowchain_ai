/**
 * Deterministic Mulberry32 PRNG for repeatable traffic simulations.
 * Every spawn, turn choice, speed variance, and signal offset draws from this stream.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = (seed >>> 0) || 1;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a float in [min, max). */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** Returns an integer in [min, max] inclusive. */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  /** Picks a random element from a non-empty array. */
  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }
}

export function normalizeSeed(value: number | string): number {
  const num = typeof value === 'string' ? parseInt(value, 10) : value;
  if (!Number.isFinite(num) || Number.isNaN(num)) {
    return 42019;
  }
  return Math.max(1, Math.min(999999, Math.abs(Math.floor(num))));
}
