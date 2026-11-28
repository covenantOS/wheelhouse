import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

interface TabLock {
  readonly semaphore: Semaphore.Semaphore;
  users: number;
}

export class TabLockRegistry<Key> {
  private readonly locks = new Map<Key, TabLock>();

  get size(): number {
    return this.locks.size;
  }

  withPermit<A, E, R>(key: Key, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
    return Effect.suspend(() => {
      let lock = this.locks.get(key);
      if (lock === undefined) {
        lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
        this.locks.set(key, lock);
      }
      const current = lock;
      current.users += 1;
      return current.semaphore.withPermit(effect).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            current.users -= 1;
            if (current.users === 0 && this.locks.get(key) === current) this.locks.delete(key);
          }),
        ),
      );
    });
  }
}
