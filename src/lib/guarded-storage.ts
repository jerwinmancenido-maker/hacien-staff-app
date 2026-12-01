/**
 * The Release-13 guarded storage pattern, as one shared helper.
 *
 * Browser storage can be hard-blocked (privacy mode, disabled cookies,
 * quota): every access here is wrapped in try/catch, a blocked read
 * returns null, and a blocked write/remove simply doesn't persist —
 * storage-backed memory in this app is always best-effort and must
 * never take a page down (the sound switch, the list-query memory and
 * the RecordList view mode all follow this rule; P2-G #46 consolidated
 * them onto this helper).
 */

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(kind: "session" | "local"): StorageLike | null {
  try {
    // The bare global (not window.*): identical in the browser, and the
    // form the storage tests stub. Access itself can throw when blocked.
    return (kind === "session" ? globalThis.sessionStorage : globalThis.localStorage) ?? null;
  } catch {
    return null;
  }
}

export function guardedGet(storage: StorageLike | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function guardedSet(storage: StorageLike | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Not persisted — the caller's in-session state still applies.
  }
}

export function guardedRemove(storage: StorageLike | null, key: string): void {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch {
    // Nothing to clean up when storage is unreachable.
  }
}

export function sessionStorageOrNull(): StorageLike | null {
  return browserStorage("session");
}

export function localStorageOrNull(): StorageLike | null {
  return browserStorage("local");
}

/** Enumerate keys with a prefix (for the list-query memory snapshot). */
export function guardedKeysWithPrefix(storage: StorageLike | null, prefix: string): string[] {
  if (!storage) return [];
  try {
    const full = storage as Storage;
    const keys: string[] = [];
    for (let i = 0; i < full.length; i++) {
      const key = full.key(i);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}
