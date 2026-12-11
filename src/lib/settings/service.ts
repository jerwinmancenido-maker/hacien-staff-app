// Versioned settings. Every save creates a new SettingsVersion holding the full
// snapshot, so documents created under an older version can keep reading it.
//
// The logic is written against a tiny store interface so it can be tested
// without a database; src/lib/settings/index.ts wires it to Prisma.

import { isUniqueViolation } from "@/lib/db";
import { redactPrintAccountNumbers } from "@/lib/print/account-number";
import { DEFAULT_SETTINGS } from "./defaults";
import {
  ALERT_EVENT_KEYS,
  isPlausibleWebsite,
  settingsSchema,
  settingsSections,
  type Settings,
  type SettingsKey,
} from "./schema";

export type SettingsVersionRecord = {
  id: string;
  version: number;
  data: Settings;
  changedKey: string | null;
  before: unknown;
  after: unknown;
  effectiveFrom: Date;
  createdById: string | null;
};

export type NewSettingsVersion = Omit<SettingsVersionRecord, "id" | "effectiveFrom">;

export interface SettingsStore {
  latest(): Promise<SettingsVersionRecord | null>;
  byId(id: string): Promise<SettingsVersionRecord | null>;
  create(input: NewSettingsVersion): Promise<SettingsVersionRecord>;
}

export type SettingsSnapshot = {
  versionId: string;
  version: number;
  effectiveFrom: Date;
  settings: Settings;
};

export class SettingsConflictError extends Error {
  constructor() {
    super("Settings were changed by someone else. Reload the page and try again.");
    this.name = "SettingsConflictError";
  }
}

function toSnapshot(v: SettingsVersionRecord): SettingsSnapshot {
  return {
    versionId: v.id,
    version: v.version,
    effectiveFrom: v.effectiveFrom,
    // Parse so older snapshots missing a newer section (or a newer numbering
    // format, e.g. receivingReport / billing) still get a full shape.
    settings: settingsSchema.parse({
      ...DEFAULT_SETTINGS,
      ...v.data,
      numbering: (() => {
        const merged = { ...DEFAULT_SETTINGS.numbering, ...(v.data as Partial<Settings>).numbering };
        // Scenario-hunt M1 round 2: tolerance is READ-path only, like the
        // finding-1653 website coercion below. The Leads prefix is pinned
        // to "LEAD" because website tracking links are built from the
        // issued lead reference, but that pin lives on the SAVE path only
        // (see saveSettingsSection): a stored snapshot saved before the
        // pin (e.g. a prefix of "ENQ") must not brick every settings read
        // — the app shell loads the snapshot on every signed-in page, and
        // a corrective save reads the snapshot first. Coerce just the
        // stored lead prefix back to "LEAD" so reads succeed; padding,
        // resetYearly and every other document's prefix stay as stored.
        const lead = merged.lead;
        if (!lead || lead.prefix === "LEAD") return merged;
        return { ...merged, lead: { ...lead, prefix: "LEAD" } };
      })(),
      approval: { ...DEFAULT_SETTINGS.approval, ...(v.data as Partial<Settings>).approval },
      invoiceBooklet: (() => {
        const raw = ((v.data as Partial<Settings>).invoiceBooklet ?? {}) as Record<string, unknown>;
        const def = DEFAULT_SETTINGS.invoiceBooklet;
        const rawSi = (raw.salesInvoice as Record<string, unknown> | undefined) ?? {};
        const si = { ...def.salesInvoice, ...rawSi };
        if (raw.seriesFrom !== undefined) si.seriesFrom = Number(raw.seriesFrom);
        if (raw.seriesTo !== undefined) si.seriesTo = Number(raw.seriesTo);
        if (raw.atpNo !== undefined) si.atpNo = String(raw.atpNo);
        if (raw.atpDate !== undefined) si.atpDate = String(raw.atpDate);
        if (raw.printer !== undefined) si.printer = String(raw.printer);
        const rawDr = (raw.deliveryReceipt as Record<string, unknown> | undefined) ?? {};
        const dr = { ...def.deliveryReceipt, ...rawDr };
        const rawCr = (raw.collectionReceipt as Record<string, unknown> | undefined) ?? {};
        const cr = { ...def.collectionReceipt, ...rawCr };
        return {
          ...def,
          ...raw,
          seriesFrom: si.seriesFrom,
          seriesTo: si.seriesTo,
          salesInvoice: si,
          deliveryReceipt: dr,
          collectionReceipt: cr,
        };
      })(),
      collections: { ...DEFAULT_SETTINGS.collections, ...(v.data as Partial<Settings>).collections },
      lists: {
        ...DEFAULT_SETTINGS.lists,
        ...(v.data as Partial<Settings>).lists,
        // Snapshots saved before presets existed keep the seed presets.
        paymentTermPresets:
          (v.data as Partial<Settings>).lists?.paymentTermPresets ?? DEFAULT_SETTINGS.lists.paymentTermPresets,
      },
      features: { ...DEFAULT_SETTINGS.features, ...(v.data as Partial<Settings>).features },
      alerts: (() => {
        const raw = ((v.data as Partial<Settings>).alerts ?? {}) as Partial<Settings["alerts"]>;
        const merged = {} as Settings["alerts"];
        for (const k of ALERT_EVENT_KEYS) merged[k] = { ...DEFAULT_SETTINGS.alerts[k], ...(raw[k] ?? {}) };
        return merged;
      })(),
      messaging: { ...DEFAULT_SETTINGS.messaging, ...(v.data as Partial<Settings>).messaging },
      company: (() => {
        const merged = { ...DEFAULT_SETTINGS.company, ...(v.data as Partial<Settings>).company };
        // Finding 1653 follow-up: tolerance is READ-path only and website-only.
        // A legacy stored website that fails the (save-path) format check —
        // e.g. the email address autofill once wrote here — must not brick
        // every settings read (the app shell loads the snapshot on every
        // signed-in page, and a corrective save reads the snapshot first).
        // Coerce just that one stored value to "" so reads succeed and the
        // field can be corrected by a normal save; the strict refine on the
        // company section still refuses any NEW implausible website. The
        // stored value is kept verbatim only when it would pass the field
        // schema itself: a string whose trimmed form is "" or is plausible
        // AND within the 191-char cap — a non-string, implausible, or
        // overlong stored value is coerced the same way.
        const stored = merged.website;
        if (typeof stored === "string") {
          const trimmed = stored.trim();
          if (trimmed === "" || (isPlausibleWebsite(trimmed) && trimmed.length <= 191)) {
            return merged;
          }
        }
        return { ...merged, website: "" };
      })(),
      identity: { ...DEFAULT_SETTINGS.identity, ...(v.data as Partial<Settings>).identity },
      wording: { ...DEFAULT_SETTINGS.wording, ...(v.data as Partial<Settings>).wording },
      taxYear: {
        ...DEFAULT_SETTINGS.taxYear,
        ...(v.data as Partial<Settings>).taxYear,
        incomeTaxMethodsByYear: {
          ...DEFAULT_SETTINGS.taxYear.incomeTaxMethodsByYear,
          ...((v.data as Partial<Settings>).taxYear?.incomeTaxMethodsByYear ?? {}),
        },
        holidays:
          (v.data as Partial<Settings>).taxYear?.holidays ?? DEFAULT_SETTINGS.taxYear.holidays,
        booksType:
          (v.data as Partial<Settings>).taxYear?.booksType !== undefined
            ? (v.data as Partial<Settings>).taxYear!.booksType
            : DEFAULT_SETTINGS.taxYear.booksType,
        incomeTaxMethod:
          (v.data as Partial<Settings>).taxYear?.incomeTaxMethod ??
          DEFAULT_SETTINGS.taxYear.incomeTaxMethod,
      },
      taxCalendar: (() => {
        const obligations = {
          ...DEFAULT_SETTINGS.taxCalendar.obligations,
          ...((v.data as Partial<Settings>).taxCalendar?.obligations ?? {}),
        };
        // Migrate on read: drop only the old catalog default 2551q.dueDay (15).
        // Any other dueDay (and dueMonth) is a real Settings override — keep it.
        if (obligations["2551q"]?.dueDay === 15) {
          obligations["2551q"] = {
            ...obligations["2551q"],
            dueDay: null,
          };
        }
        return {
          ...DEFAULT_SETTINGS.taxCalendar,
          ...(v.data as Partial<Settings>).taxCalendar,
          obligations,
        };
      })(),
      print: {
        ...DEFAULT_SETTINGS.print,
        ...(v.data as Partial<Settings>).print,
        showReceivingReportCosts:
          (v.data as Partial<Settings>).print?.showReceivingReportCosts ?? DEFAULT_SETTINGS.print.showReceivingReportCosts,
        banks: (v.data as Partial<Settings>).print?.banks ?? DEFAULT_SETTINGS.print.banks,
        eWallets: (v.data as Partial<Settings>).print?.eWallets ?? DEFAULT_SETTINGS.print.eWallets,
      },
    }),
  };
}

/** Current settings. Creates version 1 from seed defaults if the table is empty. */
export async function getSettingsSnapshot(store: SettingsStore): Promise<SettingsSnapshot> {
  const latest = await store.latest();
  if (latest) return toSnapshot(latest);
  const first = await store.create({
    version: 1,
    data: DEFAULT_SETTINGS,
    changedKey: null,
    before: null,
    after: null,
    createdById: null,
  });
  return toSnapshot(first);
}

/** A specific (possibly old) version, e.g. the one a document was created under. */
export async function getSettingsVersion(store: SettingsStore, versionId: string): Promise<SettingsSnapshot | null> {
  const v = await store.byId(versionId);
  return v ? toSnapshot(v) : null;
}

/** Build a SettingsSnapshot from a stored version row (same parse path as by-id). */
export function settingsSnapshotFromRecord(v: SettingsVersionRecord): SettingsSnapshot {
  return toSnapshot(v);
}

export type SaveSectionInput<K extends SettingsKey> = {
  key: K;
  value: unknown;
  userId: string;
  /** Version the user was looking at; a save on top of a newer version is rejected. */
  baseVersionId: string;
};

export type SaveSectionResult =
  | { ok: true; version: SettingsVersionRecord; changed: true }
  | { ok: true; version: SettingsVersionRecord; changed: false }
  | { ok: false; fieldErrors: Record<string, string> };

/**
 * Validate and save one settings section as a new version.
 * Returns field errors for invalid input. No-op (no new version) if nothing changed.
 */
export async function saveSettingsSection<K extends SettingsKey>(
  store: SettingsStore,
  input: SaveSectionInput<K>,
): Promise<SaveSectionResult> {
  const parsed = settingsSections[input.key].safeParse(input.value);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const path = issue.path.join(".") || "_";
      fieldErrors[path] ??= issue.message;
    }
    return { ok: false, fieldErrors };
  }

  // Finding 1650: refuse duplicate holiday dates, but ONLY here on the save
  // path. The shared schema must stay tolerant on read: a stored snapshot may
  // already contain duplicates saved before this rule existed, and toSnapshot
  // parses stored data through that schema — a schema-level check would make
  // such snapshots unreadable and block the corrective save below.
  if (input.key === "taxYear") {
    const holidays = (parsed.data as { holidays?: { ymd: string }[] }).holidays ?? [];
    const seen = new Set<string>();
    const dupes = new Set<string>();
    for (const h of holidays) {
      if (seen.has(h.ymd)) dupes.add(h.ymd);
      seen.add(h.ymd);
    }
    if (dupes.size > 0) {
      return {
        ok: false,
        fieldErrors: {
          holidays: `Duplicate holiday date: ${[...dupes].join(", ")}. Each date may be listed only once \u2014 remove the extra line.`,
        },
      };
    }
  }

  // Scenario-hunt M1 round 2: refuse a Leads prefix other than "LEAD",
  // but ONLY here on the save path (the finding-1650 pattern above). The
  // website's public tracking links are built from the issued lead
  // reference, so a free-text prefix change would strand every
  // already-issued reference (Lead.number is never renumbered). The shared
  // schema must stay tolerant on read: toSnapshot parses stored data
  // through it and coerces a legacy stored lead prefix back to "LEAD"
  // instead, so a pre-pin snapshot can never brick reads or block the
  // corrective save. Padding/resetYearly for lead stay saveable, and
  // other documents' prefixes stay free.
  if (input.key === "numbering") {
    const lead = (parsed.data as { lead?: { prefix?: string } }).lead;
    if (lead?.prefix !== "LEAD") {
      return {
        ok: false,
        fieldErrors: {
          "lead.prefix": "The Leads prefix is fixed as LEAD because website tracking links use it.",
        },
      };
    }
  }

  const current = await getSettingsSnapshot(store);
  if (current.versionId !== input.baseVersionId) throw new SettingsConflictError();

  const before = current.settings[input.key];
  const after = parsed.data;
  const latest = (await store.byId(current.versionId))!;
  if (JSON.stringify(before) === JSON.stringify(after)) {
    return { ok: true, version: latest, changed: false };
  }

  // Full receiving-account numbers must never appear in the change-log before/after
  // columns (they remain in the settings snapshot `data` so prints can use them).
  const beforeForLog = input.key === "print" ? redactPrintAccountNumbers(before) : before;
  const afterForLog = input.key === "print" ? redactPrintAccountNumbers(after) : after;

  try {
    const version = await store.create({
      version: current.version + 1,
      data: { ...current.settings, [input.key]: after },
      changedKey: input.key,
      before: beforeForLog,
      after: afterForLog,
      createdById: input.userId,
    });
    return { ok: true, version, changed: true };
  } catch (e) {
    // Concurrent save won the SettingsVersion.version unique race (P2002).
    if (isUniqueViolation(e)) throw new SettingsConflictError();
    throw e;
  }
}
