// PR 7 — the O4 quote-terms relocation against a real MySQL 8
// database (TEST_DATABASE_URL): a Print & company save that posts
// neither the relocated terms field nor a stored full account number
// preserves both; the migration then moves the terms text to its
// single home (quotes.quoteTerms) and clears the legacy leaf; quotes
// render the same terms text before and after — a quote pinned to a
// pre-move version through the legacy fallback, a new quote through
// the home.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const hasDb = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return !!url;
});

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db } from "@/lib/db";
import { getSettingsSnapshot, prismaSettingsStore, saveSettings } from "@/lib/settings";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { printSectionValueFromForm } from "@/lib/settings/form";
import { migrateQuoteTermsHome } from "@/lib/settings/quote-terms-migration";
import { getQuotePrintModel } from "@/lib/print/views";
import { createQuote } from "@/lib/services/quotes";
import { freshYear, makeCustomer, makeUser, quoteInput, tag } from "./fixtures";

const TERMS = `DB Terms ${tag()}`;
const BANK_FULL = "4444-3333-2222";

describe.skipIf(!hasDb)("PR 7 — quote terms relocation + print-save preservation (MySQL)", () => {
  let admin: Awaited<ReturnType<typeof makeUser>>;
  let pinnedQuoteId = "";

  beforeAll(async () => {
    process.env.UPLOAD_DIR = mkdtempSync(path.join(tmpdir(), "hacien-pr7-uploads-"));
    [admin] = await Promise.all([makeUser("costs")]);
  });

  afterAll(async () => {
    // Leave the shared test DB's settings at defaults for other files.
    const snap = await getSettingsSnapshot();
    await saveSettings({
      key: "quotes",
      value: DEFAULT_SETTINGS.quotes,
      userId: admin.id,
      baseVersionId: snap.versionId,
    }).catch(() => undefined);
    const snap2 = await getSettingsSnapshot();
    await saveSettings({
      key: "print",
      value: DEFAULT_SETTINGS.print,
      userId: admin.id,
      baseVersionId: snap2.versionId,
    }).catch(() => undefined);
    await db.$disconnect();
  });

  it("seeds a legacy terms text and a stored full account number", async () => {
    const snap = await getSettingsSnapshot();
    const r = await saveSettings({
      key: "print",
      value: {
        ...DEFAULT_SETTINGS.print,
        quoteTerms: TERMS,
        banks: [
          {
            bankName: "DB Bank",
            accountName: "HACIEN",
            accountLast4: "2222",
            printFullAccountNumber: true,
            accountNumberFull: BANK_FULL,
          },
        ],
      },
      userId: admin.id,
      baseVersionId: snap.versionId,
    });
    expect(r.ok).toBe(true);
  });

  it("a print save posting neither field preserves the terms text and the full number", async () => {
    const snap = await getSettingsSnapshot();
    // Exactly what the PR 7 form posts for this state: no quoteTerms
    // (relocated), no banks.0.accountNumberFull (masked, unrevealed).
    const entries: Record<string, string> = {
      paperSize: "A4",
      showReceivingReportCosts: "false",
      deliveryNotes: "",
      warrantyNotes: "",
      bankCount: "1",
      eWalletCount: "0",
      "banks.0.bankName": "DB Bank",
      "banks.0.accountName": "HACIEN",
      "banks.0.accountLast4": "2222",
      "banks.0.printFullAccountNumber": "true",
    };
    const get = (name: string) => entries[name] ?? null;
    const value = printSectionValueFromForm(get, snap.settings.print);
    const r = await saveSettings({ key: "print", value, userId: admin.id, baseVersionId: snap.versionId });
    expect(r.ok).toBe(true);
    const after = await getSettingsSnapshot();
    expect(after.settings.print.quoteTerms).toBe(TERMS);
    expect(after.settings.print.banks[0]!.accountNumberFull).toBe(BANK_FULL);
  });

  it("a quote with no own terms renders the stored text as its terms fallback", async () => {
    const year = await freshYear();
    const customer = await makeCustomer();
    const q = await createQuote(quoteInput(customer.id, year, { terms: "" }), admin);
    pinnedQuoteId = q.id;
    const model = await getQuotePrintModel(q.id);
    expect(model?.doc.terms).toBe(TERMS);
  });

  it("the migration moves the text to its single home and clears the legacy leaf", async () => {
    const report = await migrateQuoteTermsHome(prismaSettingsStore(db), admin.id);
    expect(report.status).toBe("migrated");
    const snap = await getSettingsSnapshot();
    expect(snap.settings.quotes.quoteTerms).toBe(TERMS);
    expect(snap.settings.print.quoteTerms).toBe("");
    // The stored full number is untouched by the move.
    expect(snap.settings.print.banks[0]!.accountNumberFull).toBe(BANK_FULL);
  });

  it("the pinned quote still renders its terms (legacy fallback); a new quote reads the home", async () => {
    const pinned = await getQuotePrintModel(pinnedQuoteId);
    expect(pinned?.doc.terms).toBe(TERMS);
    const year = await freshYear();
    const customer = await makeCustomer();
    const q2 = await createQuote(quoteInput(customer.id, year, { terms: "" }), admin);
    const model2 = await getQuotePrintModel(q2.id);
    expect(model2?.doc.terms).toBe(TERMS);
  });
});
