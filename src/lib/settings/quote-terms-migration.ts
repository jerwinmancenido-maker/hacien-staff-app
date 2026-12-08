// O4 relocation (Settings plan §6.4; executed by Settings PR 7): move
// the default quote terms text from its legacy home (print.quoteTerms)
// to its single home in the Quote terms section (quotes.quoteTerms),
// then clear the legacy leaf — in that order, in the same change, so
// the text exists in its new home before the old one empties and no
// second home persists on the current snapshot.
//
// Each half is an ordinary versioned section save (saveSettingsSection),
// so the settings change log shows both halves and the pinned-version
// model is untouched: older snapshots keep the text at the legacy leaf
// and keep rendering it through defaultQuoteTermsText's fallback.
//
// Destination-conflict rule (plan §6.4): if the home already holds
// DIFFERENT text, the migration writes nothing and reports both texts
// — a human decides which survives before the print field's legacy
// leaf is cleared. The run is idempotent: a legacy leaf already empty
// is a no-op, and a half-moved state (home already holds the text)
// resumes by clearing only the legacy leaf.

import {
  getSettingsSnapshot,
  saveSettingsSection,
  type SettingsStore,
  type SettingsVersionRecord,
} from "./service";

export type QuoteTermsMigrationSave = {
  key: "quotes" | "print";
  version: SettingsVersionRecord;
};

export type QuoteTermsMigrationReport =
  | { status: "noop"; reason: "legacy-empty" | "already-at-home"; saves: QuoteTermsMigrationSave[] }
  | { status: "conflict"; legacyText: string; homeText: string; saves: QuoteTermsMigrationSave[] }
  | { status: "would-migrate"; legacyText: string; saves: QuoteTermsMigrationSave[] }
  | { status: "migrated"; saves: QuoteTermsMigrationSave[] };

export async function migrateQuoteTermsHome(
  store: SettingsStore,
  userId: string,
  opts: {
    dryRun?: boolean;
    /** Runs after each section save that created a version (the operator script writes the audit rows from it). */
    onSave?: (save: QuoteTermsMigrationSave) => Promise<void>;
  } = {},
): Promise<QuoteTermsMigrationReport> {
  const snap = await getSettingsSnapshot(store);
  const legacy = snap.settings.print.quoteTerms ?? "";
  const home = snap.settings.quotes.quoteTerms ?? "";

  if (legacy === "") {
    return { status: "noop", reason: home !== "" ? "already-at-home" : "legacy-empty", saves: [] };
  }
  if (home !== "" && home !== legacy) {
    return { status: "conflict", legacyText: legacy, homeText: home, saves: [] };
  }
  if (opts.dryRun) {
    return { status: "would-migrate", legacyText: legacy, saves: [] };
  }

  const saves: QuoteTermsMigrationSave[] = [];
  let baseVersionId = snap.versionId;

  if (home !== legacy) {
    const r = await saveSettingsSection(store, {
      key: "quotes",
      value: { ...snap.settings.quotes, quoteTerms: legacy },
      userId,
      baseVersionId,
    });
    if (!r.ok) throw new Error("Quote terms migration failed while saving the Quote terms section.");
    baseVersionId = r.version.id;
    if (r.changed) {
      const save = { key: "quotes" as const, version: r.version };
      saves.push(save);
      await opts.onSave?.(save);
    }
  }

  const cleared = await saveSettingsSection(store, {
    key: "print",
    value: { ...snap.settings.print, quoteTerms: "" },
    userId,
    baseVersionId,
  });
  if (!cleared.ok) throw new Error("Quote terms migration failed while clearing the legacy print leaf.");
  if (cleared.changed) {
    const save = { key: "print" as const, version: cleared.version };
    saves.push(save);
    await opts.onSave?.(save);
  }

  return { status: "migrated", saves };
}

/**
 * Whether a Quote terms save supersedes the legacy print leaf (PR 7
 * review fix): the first save of the quotes section after the
 * relocation makes the home authoritative, so the save also clears
 * the legacy leaf — the admin has seen the field (the card displays
 * the EFFECTIVE text, legacy included) and whatever they save is
 * the intent. The clear fires only when the home held nothing before
 * the save (the ordinary pre-migration state) or the saved home now
 * equals the legacy text (a manual conflict resolution). A genuine
 * conflict — home already held different text and still does — is
 * left untouched for the operator migration's human decision.
 */
export function legacyClearDecision(input: {
  legacyText: string;
  homeBefore: string;
  homeAfter: string;
}): boolean {
  if (input.legacyText === "") return false;
  return input.homeBefore === "" || input.homeAfter === input.legacyText;
}

/** One-line operator summary of a migration report (never called with bank data — terms text only). */
export function formatQuoteTermsMigrationReport(report: QuoteTermsMigrationReport): string {
  switch (report.status) {
    case "noop":
      return report.reason === "already-at-home"
        ? "NO-OP: the legacy print leaf is already empty and the Quote terms home holds text."
        : "NO-OP: no stored quote terms text at the legacy print leaf — nothing to move.";
    case "conflict":
      return [
        "CONFLICT: the Quote terms home already holds different text — nothing was written.",
        `  legacy print.quoteTerms: ${JSON.stringify(report.legacyText)}`,
        `  quotes.quoteTerms (home): ${JSON.stringify(report.homeText)}`,
        "Decide which text survives, set the home to it, then re-run to clear the legacy leaf.",
      ].join("\n");
    case "would-migrate":
      return `DRY RUN: would move ${report.legacyText.length} chars from print.quoteTerms to quotes.quoteTerms and clear the legacy leaf. Nothing was written.`;
    case "migrated":
      return `MIGRATED: saves ${report.saves.map((s) => `${s.key} → version ${s.version.version}`).join(", ")}. The text now lives at quotes.quoteTerms; print.quoteTerms is empty.`;
  }
}
