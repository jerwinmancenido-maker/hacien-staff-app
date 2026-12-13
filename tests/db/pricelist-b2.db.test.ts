// Pricelist plan S2 (build item B2) — importer staging, end to end.
//
// B2 is parse / staging / diff ONLY (phase map S2; plan §7A.2 B2):
// a staged import writes a private batch + staged rows and a diff
// report. It NEVER applies: no Item is created, no cost record is
// written, no catalogue field moves (apply is B3). This suite pins
// AT-I4 (exact-MPN match; name-only = suggestion; near-match listed;
// no auto-create) and AT-I5 (quote-born draft Items matched) against
// the real staging service, plus the staging guards: admin-only,
// same-hash refusal (§3.1.1(c)), and --dry-run writes nothing (the
// seed command's house discipline).

import { afterAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { formatImportReport, pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { resolveQuoteCatalog } from "@/lib/services/quote-catalog";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-01-10T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

function csvBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

async function stageCsv(
  actor: Awaited<ReturnType<typeof makeUser>>,
  text: string,
  overrides: Record<string, unknown> & { salt?: boolean } = {},
) {
  const { salt = true, ...rest } = overrides;
  // The same-hash guard keys on the file bytes, and this suite shares
  // one test DB across runs — salt each call's bytes with a unique
  // trailing section line (a lone cell parses as a section header and
  // yields no rows) so re-runs never trip the guard on their own
  // leftovers. The same-hash test itself opts out with salt: false.
  const body = salt ? `${text}RUN-${tag()},,,,\n` : text;
  return pricelistImportStaging.stage(
    {
      supplierCode: `CANON-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes: csvBytes(body),
      today: TODAY,
      ...rest,
    },
    actor,
  );
}

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B2 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B2-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

describe.skipIf(!hasDb)("pricelist B2 — staging writes a batch + staged rows, and nothing else", () => {
  it("stages a CSV: batch STAGED with counts, rows classified, audit written", async () => {
    const admin = await makeUser("costs");
    const item = await makeItem({ sku: "C-EXV-280" });
    const report = await stageCsv(
      admin,
      HEADER +
        "C-EXV-280,Canon Toner 070,1600,2027-01-05,2027-01-31,On stock\n" +
        "NEW-1,Brand New Product,2500,2027-01-05,2027-01-31,\n",
    );
    expect(report.dryRun).toBe(false);
    expect(report.batchId).toBeTruthy();

    const batch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: report.batchId! } });
    expect(batch.status).toBe("STAGED");
    expect(batch.newCount).toBe(1);
    expect(batch.sourceFileHash).toMatch(/^[0-9a-f]{64}$/);

    const rows = await db.pricelistImportRow.findMany({ where: { batchId: batch.id }, orderBy: { rowNumber: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.classification).toBe("MATCHED_CHANGED"); // first record for this Item from this list
    expect(rows[0]!.matchedItemId).toBe(item.id);
    expect(rows[1]!.classification).toBe("CANDIDATE");

    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: batch.id },
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
    expect(audits[0]!.userId).toBe(admin.id);
  });

  it("creates NO Items and NO cost records — staging is not apply (B3's fence)", async () => {
    const admin = await makeUser("costs");
    const itemsBefore = await db.item.count();
    const recordsBefore = await db.itemCostRecord.count();
    await stageCsv(admin, HEADER + "FRESH-1,Never Seen Before,900,2027-01-05,2027-01-31,\n");
    expect(await db.item.count()).toBe(itemsBefore);
    expect(await db.itemCostRecord.count()).toBe(recordsBefore);
  });

  it("a dry run reports the same classes and writes nothing at all", async () => {
    const admin = await makeUser("costs");
    const batchesBefore = await db.pricelistImportBatch.count();
    const report = await stageCsv(admin, HEADER + "DRY-1,Dry Run Product,900,2027-01-05,2027-01-31,\n", {
      dryRun: true,
    });
    expect(report.dryRun).toBe(true);
    expect(report.batchId).toBeNull();
    expect(report.counts.CANDIDATE).toBe(1);
    expect(await db.pricelistImportBatch.count()).toBe(batchesBefore);
  });

  it("refuses a non-admin actor", async () => {
    const staff = await makeUser("staff");
    await expect(stageCsv(staff, HEADER + "X-1,Widget,100,2027-01-05,2027-01-31,\n")).rejects.toBeInstanceOf(
      PricelistRuleError,
    );
  });

  it("refuses a same-hash re-import, naming the first batch (§3.1.1(c))", async () => {
    const admin = await makeUser("costs");
    const text = HEADER + `HASH-${tag()},Hash Product,100,2027-01-05,2027-01-31,\n`;
    const first = await stageCsv(admin, text, { salt: false });
    await expect(stageCsv(admin, text, { salt: false })).rejects.toThrow(
      new RegExp(`duplicate of batch ${first.batchId}`, "i"),
    );
  });

  it("diffs against the previous APPLIED batch: price change, dates-only and removed rows", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const itemA = await makeItem({ sku: "DIFF-A" });
    const itemB = await makeItem({ sku: "DIFF-B" });
    const itemC = await makeItem({ sku: "DIFF-C" });
    const prev = await db.pricelistImportBatch.create({
      data: {
        supplierCode,
        vendorBrand: "Canon",
        sourceFileName: "canon-dec.csv",
        sourceFileHash: `prev-${tag()}`,
        listDate: new Date("2026-12-01T00:00:00Z"),
        validUntil: new Date("2026-12-31T00:00:00Z"),
        status: "APPLIED",
        createdById: admin.id,
        appliedById: admin.id,
        appliedAt: new Date("2026-12-02T00:00:00Z"),
      },
    });
    const mkRecord = (itemId: string, mpn: string, dp: string) =>
      db.itemCostRecord.create({
        data: {
          itemId,
          batchId: prev.id,
          supplierCode,
          normalizedMpn: mpn,
          dp,
          quoteDate: new Date("2026-12-01T00:00:00Z"),
          validUntil: new Date("2026-12-31T00:00:00Z"),
          createdById: admin.id,
        },
      });
    await mkRecord(itemA.id, "DIFFA", "100.00");
    await mkRecord(itemB.id, "DIFFB", "200.00");
    await mkRecord(itemC.id, "DIFFC", "300.00");

    const report = await stageCsv(
      admin,
      HEADER +
        "DIFF-A,Product A,120,2027-01-05,2027-01-31,\n" + // price change
        "DIFF-B,Product B,200,2027-01-05,2027-01-31,\n", // dates only
      // The hand-made predecessor arrived as canon-dec.csv; this
      // staging joins its (legacy) lineage under a new file name —
      // the amendment's rename-continuation confirmation, given
      // explicitly here because the diff is what this test pins.
      { supplierCode, confirmDifferentFileName: true },
    );
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    const byClass = new Map(rows.map((r) => [r.classification, r]));
    expect(byClass.get("MATCHED_CHANGED")!.matchedItemId).toBe(itemA.id);
    expect(byClass.get("DATES_ONLY")!.matchedItemId).toBe(itemB.id);
    expect(byClass.get("REMOVED")!.matchedItemId).toBe(itemC.id);

    const batch = await db.pricelistImportBatch.findUniqueOrThrow({ where: { id: report.batchId! } });
    expect(batch.changedCount).toBe(1);
    expect(batch.datesOnlyCount).toBe(1);
    expect(batch.removedCount).toBe(1);
  });
});

describe.skipIf(!hasDb)("pricelist B2 — AT-I4 / AT-I5 matching against real Items", () => {
  it("AT-I5: a quote-born draft Item (auto-created by the quote resolver, hidden draft) is matched, not duplicated", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const sku = `QB-${t}`;
    const created = await db.$transaction(async (tx) => {
      const { resolved } = await resolveQuoteCatalog(
        tx,
        [
          {
            description: `Quote Born Toner ${t}`,
            kind: "GOODS",
            unit: "pc",
            unitPrice: "1500",
            newCatalog: { sku, brand: "Canon" },
          },
        ],
        { actorId: admin.id, quoteId: `b2-test-${t}` },
      );
      return resolved[0]!.itemId!;
    });
    const born = await db.item.findUniqueOrThrow({
      where: { id: created },
      include: { storeCatalogueItem: true },
    });
    expect(born.sku).toBe(sku);
    // The quote-born Item carries the hidden catalogue auto-draft (§5 of
    // the typed-product plan): it exists, unpublished — exactly the
    // population §3.1.1(a)(4) says matching must reach.
    expect(born.storeCatalogueItem?.publishedAt ?? null).toBeNull();

    const itemsBefore = await db.item.count();
    const report = await stageCsv(admin, HEADER + `${sku},Quote Born Toner ${t},1600,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchedItemId).toBe(created);
    expect(await db.item.count()).toBe(itemsBefore);
  });

  it("AT-I4: name-only hit stages as SUGGESTED_MATCH and the report shows it as a suggestion", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const item = await makeItem({ name: `Suggestible Toner ${t}`, sku: `OTHER-${t}` });
    const report = await stageCsv(admin, HEADER + `NOMP-${t},Suggestible Toner ${t},800,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows[0]!.classification).toBe("SUGGESTED_MATCH");
    expect(rows[0]!.matchedItemId).toBeNull();
    const text = formatImportReport(report);
    expect(text).toMatch(/suggestion/i);
    expect(text).toContain(item.name);
  });

  it("the report neutralises formula-leading text from the file (AT-I2, report surface)", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(admin, HEADER + "EVIL-1,=2+5+cmd,100,2027-01-05,2027-01-31,\n");
    const text = formatImportReport(report);
    expect(text).not.toMatch(/^=2\+5\+cmd/m);
    expect(text).toContain("'=2+5+cmd");
  });

  it("a disclaimer-shaped single-cell row stages as a note row in the report, not a refusal", async () => {
    const admin = await makeUser("costs");
    const disclaimer = "D".repeat(280);
    const report = await stageCsv(
      admin,
      HEADER + `NOTE-${tag()},Noted Widget,100,2027-01-05,2027-01-31,\n` + `${disclaimer},,,,\n`,
      { dryRun: true },
    );
    expect(report.noteRows).toEqual([{ rowNumber: 3, chars: 280 }]);
    const text = formatImportReport(report);
    expect(text).toContain("Note rows skipped: 1");
    expect(text).toContain("row 3 — 280 characters");
    // Dry run: nothing staged, and the note row is not among the entries.
    expect(report.batchId).toBeNull();
    expect(report.entries).toHaveLength(1);
  });
});

describe.skipIf(!hasDb)("pricelist B2 fix round — §3.1.1(c) under concurrency (hunt Major 2)", () => {
  it("three simultaneous stagings of the same file land exactly ONE batch; the losers are refused as duplicates", async () => {
    const admin = await makeUser("costs");
    const text = HEADER + `RACE-${tag()},Race Product,100,2027-01-05,2027-01-31,\n`;
    const bytes = csvBytes(text);
    const attempt = () =>
      pricelistImportStaging.stage(
        {
          // A different supplier code per attempt on purpose: the
          // same-hash refusal keys on the file, not the supplier.
          supplierCode: `CANON-${tag()}`,
          vendorBrand: "Canon",
          listDate: new Date("2027-01-05T00:00:00Z"),
          validUntil: new Date("2027-01-31T00:00:00Z"),
          sourceFileName: "canon-race.csv",
          bytes,
          today: TODAY,
        },
        admin,
      );
    const results = await Promise.allSettled([attempt(), attempt(), attempt()]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      const reason = (r as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(PricelistRuleError);
      expect(String(reason?.message)).toMatch(/duplicate of batch/i);
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    expect(await db.pricelistImportBatch.count({ where: { sourceFileHash: hash } })).toBe(1);
  });
});

describe.skipIf(!hasDb)("pricelist B2 fix round — field caps + matched-Item state (hunt Minors 2 + 4)", () => {
  it("refuses a vendor/brand longer than the batch column holds, as a rule error", async () => {
    const admin = await makeUser("costs");
    await expect(
      stageCsv(admin, HEADER + "X-1,Widget,100,2027-01-05,2027-01-31,\n", { vendorBrand: "B".repeat(121) }),
    ).rejects.toBeInstanceOf(PricelistRuleError);
  });

  it("stages a single-cell row too long for the section column as a note row — in the report, never staged, not a refusal", async () => {
    const admin = await makeUser("costs");
    const longNote = "S".repeat(200);
    const report = await stageCsv(
      admin,
      HEADER + `${longNote},,,,\n` + "X-1,Widget,100,2027-01-05,2027-01-31,\n",
    );
    // The note row is in the report, with its row number…
    expect(report.noteRows).toEqual([{ rowNumber: 2, chars: 200 }]);
    // …and it is NOT among the staged rows: only the product row lands,
    // with no section taken from the note.
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).toBe("Widget");
    expect(rows[0]!.section).toBeNull();
  });

  it("a file of only note rows is refused as having no data rows — no batch is created, no hash burned", async () => {
    const admin = await makeUser("costs");
    const text = HEADER + `${"S".repeat(200)},,,,\n`;
    const batchesBefore = await db.pricelistImportBatch.count();
    await expect(stageCsv(admin, text, { salt: false })).rejects.toBeInstanceOf(PricelistRuleError);
    // The identical bytes refuse the same way a second time: the first
    // refusal recorded no batch, so the file hash was not burned.
    await expect(stageCsv(admin, text, { salt: false })).rejects.toThrow(/no data rows/);
    expect(await db.pricelistImportBatch.count()).toBe(batchesBefore);
  });

  it("marks a staged row whose MPN match is an INACTIVE Item — on the row and in the report", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const dead = await makeItem({ sku: `DEAD-${t}`, active: false });
    const report = await stageCsv(admin, HEADER + `DEAD-${t},Retired Widget,100,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchedItemId).toBe(dead.id);
    expect(rows[0]!.matchedItemActive).toBe(false);
    expect(formatImportReport(report)).toMatch(/inactive/i);
  });

  it("an ACTIVE matched Item is marked active, and the report does not call it inactive", async () => {
    const admin = await makeUser("costs");
    const t = tag();
    const live = await makeItem({ sku: `LIVE-${t}`, active: true });
    const report = await stageCsv(admin, HEADER + `LIVE-${t},Live Widget,100,2027-01-05,2027-01-31,\n`);
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.matchedItemId).toBe(live.id);
    expect(rows[0]!.matchedItemActive).toBe(true);
    expect(formatImportReport(report)).not.toMatch(/inactive/i);
  });
});

describe.skipIf(!hasDb)("pricelist B2 rehearsal fix round — sheet + header-row pass-through (§7A.1)", () => {
  it("stages a CSV whose header sits under a title line, and the audit carries the header-row provenance", async () => {
    const admin = await makeUser("costs");
    const report = await stageCsv(
      admin,
      "Distributor Price List — Q4\n" + HEADER + "HR-1,Header Row Widget,700,2027-01-05,2027-01-31,\n",
      { headerRow: 2 },
    );
    expect(report.headerRow).toBe(2);
    expect(report.sheetName).toBeNull();
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.distributorPartCode).toBe("HR-1");
    expect(rows[0]!.rowNumber).toBe(3);
    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: report.batchId! },
    });
    expect(audits.length).toBeGreaterThanOrEqual(1);
    const after = audits[0]!.after as unknown as Record<string, unknown>;
    expect(after.headerRow).toBe(2);
    expect(formatImportReport(report)).toContain("Header row: 2");
  });

  it("without the header-row choice the same file refuses — the title line is not a header", async () => {
    const admin = await makeUser("costs");
    await expect(
      stageCsv(admin, "Distributor Price List — Q4\n" + HEADER + "HR-2,Other Widget,700,2027-01-05,2027-01-31,\n"),
    ).rejects.toThrow(/no column found/i);
  });
});

// --- Minimal stored-zip XLSX book (inline strings, no sharedStrings) ---

function storedZip(entries: { name: string; data: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, e.data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + e.data.length;
  }
  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function xlsxBookInline(salt: string): Buffer {
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const open = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
  const close = `</sheetData></worksheet>`;
  const cover = open + `<row r="1">${cell("A1", `Cover ${salt}`)}</row>` + close;
  const list =
    open +
    `<row r="1">${cell("A1", "Part Number")}${cell("B1", "Description")}${cell("C1", "DP")}${cell("D1", "Quote Date")}${cell("E1", "Valid Until")}${cell("F1", "Stock")}</row>` +
    `<row r="2">${cell("A2", "XL-1")}${cell("B2", "XLSX Widget")}<c r="C2"><v>1600</v></c>${cell("D2", "2027-01-05")}${cell("E2", "2027-01-31")}${cell("F2", "On stock")}</row>` +
    close;
  const workbook =
    `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    `<sheet name="Cover" sheetId="1" r:id="rId1"/><sheet name="Pricelist" sheetId="2" r:id="rId2"/>` +
    `</sheets></workbook>`;
  const rels =
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `</Relationships>`;
  return storedZip([
    { name: "xl/workbook.xml", data: Buffer.from(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(rels) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(cover) },
    { name: "xl/worksheets/sheet2.xml", data: Buffer.from(list) },
  ]);
}

describe.skipIf(!hasDb)("pricelist B2 panel fix round — XLSX sheet staging + the selection-key guard (hash-guard amendment)", () => {
  it("stages an XLSX by named sheet: rows land, and the report + audit carry the sheet provenance", async () => {
    const admin = await makeUser("costs");
    const bytes = xlsxBookInline(tag());
    const report = await pricelistImportStaging.stage(
      {
        supplierCode: `CANON-${tag()}`,
        vendorBrand: "Canon",
        listDate: new Date("2027-01-05T00:00:00Z"),
        validUntil: new Date("2027-01-31T00:00:00Z"),
        sourceFileName: "canon-book.xlsx",
        bytes,
        sheet: "Pricelist",
        today: TODAY,
      },
      admin,
    );
    expect(report.sheetName).toBe("Pricelist");
    expect(report.headerRow).toBe(1);
    expect(report.batchId).toBeTruthy();
    const rows = await db.pricelistImportRow.findMany({ where: { batchId: report.batchId! } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.distributorPartCode).toBe("XL-1");
    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: report.batchId! },
    });
    const after = audits[0]!.after as unknown as Record<string, unknown>;
    expect(after.sheet).toBe("Pricelist");
    expect(after.sheetName).toBe("Pricelist");
    expect(formatImportReport(report)).toContain("Sheet: Pricelist — header row 1");
  });

  it("the same file under the SAME selection is refused — and the refusal names the prior staging's selection (the amendment re-keys the guard from the file to the selection; a different sheet stages — pinned in the B7 suite)", async () => {
    const admin = await makeUser("costs");
    const bytes = xlsxBookInline(tag());
    const base = {
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-book.xlsx",
      bytes,
      today: TODAY,
    };
    const supplierCode = `CANON-${tag()}`;
    await pricelistImportStaging.stage({ ...base, supplierCode, sheet: "Pricelist" }, admin);
    let err: unknown = null;
    try {
      await pricelistImportStaging.stage({ ...base, supplierCode, sheet: "Pricelist" }, admin);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PricelistRuleError);
    const message = (err as Error).message;
    expect(message).toMatch(/duplicate of batch/);
    expect(message).toMatch(/same selection was already imported/);
    expect(message).toMatch(/sheet "Pricelist", header row 1/);
    expect(message).toMatch(/a different sheet of the same file/);
  });
});

afterAll(async () => {
  await db.$disconnect();
});
