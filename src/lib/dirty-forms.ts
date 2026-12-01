/**
 * #52 (sign-out heads-up): the unsaved-changes core.
 *
 * Two pure pieces, shared by every editor on the useFormAction path:
 * - a snapshot compare — a form's entries at attach time (the saved
 *   baseline) vs now; any difference means unsaved work;
 * - a registry of per-form dirty flags that the sign-out control and
 *   the beforeunload guard consult.
 *
 * Nothing here touches the DOM or window: the DOM adapter lives in
 * useFormAction, which feeds this module plain entry lists. The
 * registry is only ever imported by client components.
 */

export type FormSnapshot = ReadonlyArray<readonly [string, string]>;

/** One FormData entry value → its comparable string form. */
function entryValue(value: unknown): string {
  if (typeof value === "string") return value;
  // A File (or Blob) cannot be compared by content; name + size is
  // enough to notice a different pick.
  if (typeof value === "object" && value !== null && "name" in value && "size" in value) {
    const f = value as { name: unknown; size: unknown };
    return `file:${String(f.name)}:${String(f.size)}`;
  }
  return String(value);
}

/** Normalise an iterable of raw form entries into a comparable snapshot. */
export function snapshotEntries(entries: Iterable<readonly [string, unknown]>): FormSnapshot {
  const out: [string, string][] = [];
  for (const [name, value] of entries) out.push([name, entryValue(value)]);
  return out;
}

export function snapshotsEqual(a: FormSnapshot, b: FormSnapshot): boolean {
  if (a.length !== b.length) return false;
  // Compare per field name, values in order: a repeated field (a
  // checkbox group, a multi-select) is dirty when its value list
  // changes at all; field order in the form does not matter.
  const group = (s: FormSnapshot) => {
    const m = new Map<string, string[]>();
    for (const [k, v] of s) {
      const list = m.get(k);
      if (list) list.push(v);
      else m.set(k, [v]);
    }
    return m;
  };
  const ga = group(a);
  const gb = group(b);
  if (ga.size !== gb.size) return false;
  for (const [k, vs] of ga) {
    const ws = gb.get(k);
    if (!ws || ws.length !== vs.length) return false;
    for (let i = 0; i < vs.length; i++) if (vs[i] !== ws[i]) return false;
  }
  return true;
}

export interface DirtyRegistry {
  register(id: string): void;
  unregister(id: string): void;
  setDirty(id: string, dirty: boolean): void;
  isDirty(id: string): boolean;
  isAnyDirty(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createDirtyRegistry(): DirtyRegistry {
  const flags = new Map<string, boolean>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };
  return {
    register(id) {
      if (!flags.has(id)) {
        flags.set(id, false);
        notify();
      }
    },
    unregister(id) {
      if (flags.delete(id)) notify();
    },
    setDirty(id, dirty) {
      if (flags.get(id) === dirty) return;
      flags.set(id, dirty);
      notify();
    },
    isDirty(id) {
      return flags.get(id) === true;
    },
    isAnyDirty() {
      for (const v of flags.values()) if (v) return true;
      return false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The app-wide registry. Client components only. */
export const dirtyForms: DirtyRegistry = createDirtyRegistry();
