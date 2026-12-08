// PR 7 — the O4 quote-terms relocation's safety legs (unit level):
// the print save's preservation wrapper, the single read helper, and
// the migration over an in-memory store. The DB-level proof (real
// store, rendered quote) is tests/db/settings-quote-terms.db.test.ts.

import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { printSectionValueFromForm } from "@/lib/settings/form";
import {
  getSettingsSnapshot,
  saveSettingsSection,
  type SettingsStore,
  type SettingsVersionRecord,
} from "@/lib/settings/service";
import { legacyClearDecision, migrateQuoteTermsHome } from "@/lib/settings/quote-terms-migration";
import { defaultQuoteTermsText } from "@/lib/print/quote-terms";

/** In-memory store with the same contract as the Prisma one (tests/settings.test.ts pattern). */
function memoryStore(): SettingsStore & { rows: SettingsVersionRecord[] } {
  const rows: SettingsVersionRecord[] = [];
  let n = 0;
  return {
    rows,
    async latest() {
      return rows.reduce<SettingsVersionRecord | null>((a, r) => (!a || r.version > a.version ? r : a), null);
    },
    async byId(id) {
      return rows.find((r) => r.id === id) ?? null;
    },
    async create(input) {
      if (rows.some((r) => r.version === input.version)) throw new Error("unique version");
      const row = { ...structuredClone(input), id: `v${++n}`, effectiveFrom: new Date(Date.UTC(2026, 11, n)) };
      rows.push(row);
      return structuredClone(row);
    },
  };
}

const getFrom = (entries: Record<string, string>) => (name: string) => entries[name] ?? null;

/** The fields the Print & company form posts for one bank row (PR 7 shape: no quoteTerms, no full number). */
function printFormEntries(extra: Record<string, string> = {}): Record<string, string> {
  return {
    paperSize: "A4",
    showReceivingReportCosts: "false",
    deliveryNotes: "DN",
    warrantyNotes: "WN",
    bankCount: "1",
    eWalletCount: "0",
    "banks.0.bankName": "Bank",
    "banks.0.accountName": "Acct",
    "banks.0.accountLast4": "1234",
    "banks.0.printFullAccountNumber": "false",
    ...extra,
  };
}

const CURRENT_PRINT = {
  quoteTerms: "QT-KEEP",
  banks: [{ accountNumberFull: "1111-2222-3333" }],
  eWallets: [] as { accountNumberFull?: string }[],
};

describe("printSectionValueFromForm — a print save never wipes what the form does not post", () => {
  it("preserves the legacy quoteTerms leaf when the form posts none (O4)", () => {
    const value = printSectionValueFromForm(getFrom(printFormEntries()), CURRENT_PRINT) as {
      quoteTerms?: string;
    };
    expect(value.quoteTerms).toBe("QT-KEEP");
  });

  it("a posted quoteTerms wins over the stored one (posted always wins)", () => {
    const value = printSectionValueFromForm(
      getFrom(printFormEntries({ quoteTerms: "QT-NEW" })),
      CURRENT_PRINT,
    ) as { quoteTerms?: string };
    expect(value.quoteTerms).toBe("QT-NEW");
  });

  it("preserves an unrevealed account's full number by row index", () => {
    const value = printSectionValueFromForm(getFrom(printFormEntries()), CURRENT_PRINT) as {
      banks: { accountNumberFull?: string }[];
    };
    expect(value.banks[0]!.accountNumberFull).toBe("1111-2222-3333");
  });

  it("a posted full number wins — that is how a number is set or replaced", () => {
    const value = printSectionValueFromForm(
      getFrom(printFormEntries({ "banks.0.accountNumberFull": "9999-8888" })),
      CURRENT_PRINT,
    ) as { banks: { accountNumberFull?: string }[] };
    expect(value.banks[0]!.accountNumberFull).toBe("9999-8888");
  });

  it("a posted EMPTY full number wins — that is how a stored number is removed", () => {
    const value = printSectionValueFromForm(
      getFrom(printFormEntries({ "banks.0.accountNumberFull": "" })),
      CURRENT_PRINT,
    ) as { banks: { accountNumberFull?: string }[] };
    expect(value.banks[0]!.accountNumberFull).toBe("");
  });

  it("a row whose visible fields were ALL cleared is being removed — its number is not preserved", () => {
    // The removal gesture (PR 7 review fix): the parser drops the
    // fully-blank row, so the saved section loses the account cleanly
    // instead of resurrecting it behind an invisible value.
    const value = printSectionValueFromForm(
      getFrom(
        printFormEntries({
          "banks.0.bankName": "",
          "banks.0.accountName": "",
          "banks.0.accountLast4": "",
        }),
      ),
      CURRENT_PRINT,
    ) as { banks: unknown[] };
    expect(value.banks).toEqual([]);
  });

  it("a partially-cleared row keeps its preserved number (its blank fields surface their own errors)", () => {
    const value = printSectionValueFromForm(
      getFrom(printFormEntries({ "banks.0.accountLast4": "" })),
      CURRENT_PRINT,
    ) as { banks: { accountNumberFull?: string }[] };
    expect(value.banks[0]!.accountNumberFull).toBe("1111-2222-3333");
  });

  it("a row beyond the stored ones has nothing to preserve", () => {
    const value = printSectionValueFromForm(
      getFrom(
        printFormEntries({
          bankCount: "2",
          "banks.1.bankName": "Second",
          "banks.1.accountName": "Acct 2",
          "banks.1.accountLast4": "9876",
          "banks.1.printFullAccountNumber": "false",
        }),
      ),
      CURRENT_PRINT,
    ) as { banks: { accountNumberFull?: string }[] };
    expect(value.banks[0]!.accountNumberFull).toBe("1111-2222-3333");
    expect(value.banks[1]!.accountNumberFull).toBe("");
  });
});

describe("defaultQuoteTermsText — the single read for the default terms", () => {
  const withTerms = (home: string, legacy: string) => ({
    quotes: { defaultValidityDays: 15, quoteTerms: home },
    print: { ...DEFAULT_SETTINGS.print, quoteTerms: legacy },
  });

  it("the home wins when it holds text", () => {
    expect(defaultQuoteTermsText(withTerms("HOME", "LEGACY"))).toBe("HOME");
  });

  it("falls back to the legacy leaf for pre-move snapshots", () => {
    expect(defaultQuoteTermsText(withTerms("", "LEGACY"))).toBe("LEGACY");
  });

  it("empty everywhere reads empty", () => {
    expect(defaultQuoteTermsText(withTerms("", ""))).toBe("");
  });
});

describe("legacyClearDecision — when a quotes save supersedes the legacy leaf", () => {
  it("no legacy text → nothing to clear", () => {
    expect(legacyClearDecision({ legacyText: "", homeBefore: "", homeAfter: "" })).toBe(false);
    expect(legacyClearDecision({ legacyText: "", homeBefore: "B", homeAfter: "B" })).toBe(false);
  });

  it("home was empty (ordinary pre-migration state) → the save supersedes, whatever it set", () => {
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "", homeAfter: "A" })).toBe(true);
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "", homeAfter: "edited" })).toBe(true);
    // Even a deliberate clear: the admin saw the effective text in the
    // field and emptied it — the legacy leaf must not resurrect it.
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "", homeAfter: "" })).toBe(true);
  });

  it("a genuine conflict (home held different text and still does) is left for the operator migration", () => {
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "B", homeAfter: "B" })).toBe(false);
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "B", homeAfter: "C" })).toBe(false);
  });

  it("resolving the conflict by adopting the legacy text clears it", () => {
    expect(legacyClearDecision({ legacyText: "A", homeBefore: "B", homeAfter: "A" })).toBe(true);
  });
});

describe("migrateQuoteTermsHome — the O4 relocation", () => {
  async function seededStore(printTerms: string, homeTerms: string) {
    const store = memoryStore();
    const snap0 = await getSettingsSnapshot(store);
    const r1 = await saveSettingsSection(store, {
      key: "print",
      value: { ...DEFAULT_SETTINGS.print, quoteTerms: printTerms },
      userId: "admin-1",
      baseVersionId: snap0.versionId,
    });
    if (!r1.ok) throw new Error("seed print failed");
    const r2 = await saveSettingsSection(store, {
      key: "quotes",
      value: { ...DEFAULT_SETTINGS.quotes, quoteTerms: homeTerms },
      userId: "admin-1",
      baseVersionId: r1.version.id,
    });
    if (!r2.ok) throw new Error("seed quotes failed");
    return store;
  }

  it("moves the text home, then clears the legacy leaf (two saves, in that order)", async () => {
    const store = await seededStore("Terms A", "");
    const before = store.rows.length;
    const saves: string[] = [];
    const report = await migrateQuoteTermsHome(store, "admin-1", {
      onSave: async (s) => {
        saves.push(s.key);
      },
    });
    expect(report.status).toBe("migrated");
    expect(saves).toEqual(["quotes", "print"]);
    expect(store.rows.length).toBe(before + 2);
    const snap = await getSettingsSnapshot(store);
    expect(snap.settings.quotes.quoteTerms).toBe("Terms A");
    expect(snap.settings.print.quoteTerms).toBe("");
    // The read helper sees the text throughout — before, during, after.
    expect(defaultQuoteTermsText(snap.settings)).toBe("Terms A");
  });

  it("is a no-op when the legacy leaf is already empty", async () => {
    const store = await seededStore("", "");
    const before = store.rows.length;
    const report = await migrateQuoteTermsHome(store, "admin-1");
    expect(report.status).toBe("noop");
    expect(store.rows.length).toBe(before);
  });

  it("reports already-at-home when only the home holds text", async () => {
    const store = await seededStore("", "Terms B");
    const report = await migrateQuoteTermsHome(store, "admin-1");
    expect(report).toMatchObject({ status: "noop", reason: "already-at-home" });
  });

  it("conflict: different text in the home — nothing is written, both texts reported", async () => {
    const store = await seededStore("Terms A", "Terms B");
    const before = store.rows.length;
    const report = await migrateQuoteTermsHome(store, "admin-1");
    expect(report).toMatchObject({ status: "conflict", legacyText: "Terms A", homeText: "Terms B" });
    expect(store.rows.length).toBe(before);
    const snap = await getSettingsSnapshot(store);
    expect(snap.settings.print.quoteTerms).toBe("Terms A");
    expect(snap.settings.quotes.quoteTerms).toBe("Terms B");
  });

  it("resumes a half-moved state: home already holds the text → only the legacy leaf clears", async () => {
    const store = await seededStore("Terms A", "Terms A");
    const saves: string[] = [];
    const report = await migrateQuoteTermsHome(store, "admin-1", {
      onSave: async (s) => {
        saves.push(s.key);
      },
    });
    expect(report.status).toBe("migrated");
    expect(saves).toEqual(["print"]);
    const snap = await getSettingsSnapshot(store);
    expect(snap.settings.quotes.quoteTerms).toBe("Terms A");
    expect(snap.settings.print.quoteTerms).toBe("");
  });

  it("dry run writes nothing", async () => {
    const store = await seededStore("Terms A", "");
    const before = store.rows.length;
    const report = await migrateQuoteTermsHome(store, "admin-1", { dryRun: true });
    expect(report.status).toBe("would-migrate");
    expect(store.rows.length).toBe(before);
  });

  it("running it twice is safe (second run is a no-op)", async () => {
    const store = await seededStore("Terms A", "");
    await migrateQuoteTermsHome(store, "admin-1");
    const before = store.rows.length;
    const report = await migrateQuoteTermsHome(store, "admin-1");
    expect(report.status).toBe("noop");
    expect(store.rows.length).toBe(before);
  });
});
