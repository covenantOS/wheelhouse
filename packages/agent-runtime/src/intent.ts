export function normalizeIntent(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ")
    .trim();
}

export function intentKey(origin: string, intent: string): string {
  return `${new URL(origin).origin}\u0000${normalizeIntent(intent)}`;
}

export function requiredSlotKeys(value: unknown): ReadonlyArray<string> {
  const keys = new Set<string>();
  const visit = (entry: unknown) => {
    if (typeof entry === "string") {
      for (const match of entry.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)) {
        if (match[1]) keys.add(match[1]);
      }
      return;
    }
    if (Array.isArray(entry)) {
      entry.forEach(visit);
      return;
    }
    if (entry && typeof entry === "object") Object.values(entry).forEach(visit);
  };
  visit(value);
  return [...keys].sort();
}

export function fillSlots<T>(value: T, slots: Readonly<Record<string, string>>): T {
  if (typeof value === "string") {
    return value.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (match, key: string) =>
      Object.hasOwn(slots, key) ? slots[key]! : match,
    ) as T;
  }
  if (Array.isArray(value)) return value.map((entry) => fillSlots(entry, slots)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, fillSlots(entry, slots)]),
    ) as T;
  }
  return value;
}
