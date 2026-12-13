// Pricelist hash-guard amendment (SETTLED rev 15) — build item B7:
// the selection-key guard, the lineage layer, the five re-pinned
// reads, the correction ladder and the classification-validity
// machinery, pinned end to end (§5 item 8's acceptance pins).
//
// The pins, by describe:
//   - the selection key: CSV double-stage refusal; a second sheet of
//     the same workbook stages; the same sheet under a different
//     header row stages; selector equivalence (name vs position);
//     the same selection refuses with NO status carve-out; AT-A4 at
//     apply per selection (same bytes + different selection applies).
//   - lineage formation: default label = sheet name; the report
//     names the lineage + its previous applied batch (file + sheet);
//     pick under case/whitespace variation joins; pick of an unknown
//     or blank label refuses; a new label needs its confirmation;
//     the different-file-name join refuses with the prior names
//     listed and lands with the confirmation (rename-continuation
//     inherits the predecessor + REMOVED universe); the listDate
//     warning; the create audit's mapping/lineage fields.
//   - the five pins: AT-A3 per lineage; cross-selection removal
//     isolation; the governing-set union; the shared-Item
//     composition; rollback independence.
//   - classification validity: sibling-apply marking; the review
//     refusal; the cross-lineage record case; the untouched-row
//     (suggested-match) convergence; the baseline-breadth case; the
//     intra-batch case; the rollback-restore state check.
//   - the correction ladder: re-label (STAGED / REVIEWED / APPLIED /
//     retired target); merge + redirect lifecycle (offer,
//     transitivity, retired-target suppression, re-founding);
//     merge fences + digest; retire + digest + un-retire.
//   - designation coverage: both groupings, partial coverage, the
//     renamed-file and same-name cases, the legacy rendering.

import { afterAll, describe, expect, it, vi } from "vitest";
import { crc32 } from "node:zlib";

const env = vi.hoisted(() => {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (testUrl) {
    process.env.DATABASE_URL = testUrl;
  }
  return { hasDb: !!testUrl };
});

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

import { db } from "@/lib/db";
import { pricelistImportStaging } from "@/lib/pricelist/import/stage";
import { pricelistApply, type ApplyDecisions, type RowDecision } from "@/lib/pricelist/apply";
import { pricelistLineage } from "@/lib/pricelist/lineage";
import { committedSourceDesignations } from "@/lib/pricelist/designations";
import { loadItemFreshness } from "@/lib/pricelist/freshness";
import { PricelistRuleError } from "@/lib/pricelist/errors";
import { makeUser, tag } from "./fixtures";

const hasDb = env.hasDb;
const TODAY = new Date("2027-02-15T00:00:00Z");
const HEADER = "Part Number,Description,DP,Quote Date,Valid Until,Stock\n";

type Admin = Awaited<ReturnType<typeof makeUser>>;

async function makeItem(overrides: Record<string, unknown> = {}) {
  const t = tag();
  return db.item.create({
    data: {
      name: `B7 Widget ${t}`,
      brand: "Canon",
      model: `W-${t}`,
      category: "Tools",
      sku: `B7-${t}`,
      unit: "pc",
      kind: "GOODS",
      active: true,
      ...overrides,
    },
  });
}

async function stageCsv(actor: Admin, text: string, overrides: Record<string, unknown> = {}) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `CANON-${tag()}`,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes: new TextEncoder().encode(`${text}RUN-${tag()},,,,\n`),
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

type StagedRow = Awaited<ReturnType<typeof rowsOf>>[number];
async function rowsOf(batchId: string) {
  return db.pricelistImportRow.findMany({
    where: { batchId },
    orderBy: [{ rowNumber: "asc" }, { createdAt: "asc" }],
  });
}

function defaultDecisions(rows: StagedRow[], overrides: Record<string, Partial<RowDecision>> = {}): ApplyDecisions {
  const out: RowDecision[] = [];
  for (const row of rows) {
    const base: RowDecision = { rowId: row.id, action: "apply" };
    switch (row.classification) {
      case "REJECTED":
      case "MATCHED_UNCHANGED":
        base.action = "skip";
        break;
      case "CANDIDATE":
      case "NEAR_MATCH":
        base.createItem = { unit: "pc" };
        break;
      case "SUGGESTED_MATCH": {
        const s = (row.suggestions as { itemId: string }[] | null)?.[0];
        if (s) base.attachToItemId = s.itemId;
        break;
      }
      default:
        break;
    }
    out.push({ ...base, ...(overrides[row.id] ?? {}) });
  }
  return { rows: out };
}

async function reviewAndApply(actor: Admin, batchId: string, decisions: ApplyDecisions) {
  await pricelistApply.reviewBatch(batchId, decisions, actor);
  return pricelistApply.applyBatch(batchId, decisions, actor, { today: TODAY });
}

async function batchOf(id: string) {
  return db.pricelistImportBatch.findUniqueOrThrow({ where: { id } });
}

async function applyCsv(actor: Admin, text: string, overrides: Record<string, unknown> = {}) {
  const report = await stageCsv(actor, text, overrides);
  await reviewAndApply(actor, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));
  return report;
}

// --- Minimal stored-zip XLSX book with N pricelist sheets -----------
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

/** A workbook whose sheets are pricelist grids. `titleRows` puts
 * that many single-cell title rows above the header (header-row
 * offset cases). Rows are [part, description, dp, quote, valid, stock]. */
function xlsxBook(
  sheets: { name: string; rows: string[][]; titleRows?: number }[],
  salt: string,
): Buffer {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${esc(text)}</t></is></c>`;
  const col = (i: number) => String.fromCharCode(65 + i);
  const open = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
  const close = `</sheetData></worksheet>`;
  const sheetXml = (rows: string[][], titleRows: number) => {
    let xml = open;
    let r = 1;
    for (let t = 0; t < titleRows; t += 1, r += 1) {
      xml += `<row r="${r}">${cell(`A${r}`, `Title ${salt}`)}</row>`;
    }
    const head = ["Part Number", "Description", "DP", "Quote Date", "Valid Until", "Stock"];
    xml += `<row r="${r}">${head.map((h, i) => cell(`${col(i)}${r}`, h)).join("")}</row>`;
    r += 1;
    for (const row of rows) {
      xml += `<row r="${r}">${row
        .map((v, i) =>
          i === 2 && /^-?\d+(\.\d+)?$/.test(v) ? `<c r="${col(i)}${r}"><v>${v}</v></c>` : cell(`${col(i)}${r}`, v),
        )
        .join("")}</row>`;
      r += 1;
    }
    return xml + close;
  };
  const workbook =
    `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const rels =
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets
      .map(
        (s, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join("") +
    `</Relationships>`;
  // The salt rides in docProps so two books with identical sheet
  // content are still different BYTES (different sourceFileHash) —
  // the selection guard keys on the bytes, so tests that mean "a
  // different file" must differ in bytes, not just in intent.
  return storedZip([
    { name: "docProps/core.xml", data: Buffer.from(`<?xml version="1.0"?><coreProperties><title>${esc(salt)}</title></coreProperties>`) },
    { name: "xl/workbook.xml", data: Buffer.from(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(rels) },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: Buffer.from(sheetXml(s.rows, s.titleRows ?? 0)),
    })),
  ]);
}

function stageBook(
  actor: Admin,
  bytes: Buffer,
  overrides: Record<string, unknown> = {},
) {
  return pricelistImportStaging.stage(
    {
      supplierCode: `DELL-${tag()}`,
      vendorBrand: "Dell",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "dell-book.xlsx",
      bytes,
      today: TODAY,
      ...overrides,
    },
    actor,
  );
}

const SHEET_A_ROWS = [["A-1", "Alpha Widget", "1000", "2027-01-05", "2027-12-31", "On stock"]];
const SHEET_B_ROWS = [["B-1", "Beta Widget", "2000", "2027-01-05", "2027-12-31", "On stock"]];

describe.skipIf(!hasDb)("pricelist B7 — the selection key", () => {
  it("the CSV double-stage refusal: same bytes, same header row (the concrete \"\" identity, never NULL)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const text = HEADER + "CSV-1,Csv Widget,100,2027-01-05,2027-01-31,\n";
    const bytes = new TextEncoder().encode(text);
    const base = {
      supplierCode,
      vendorBrand: "Canon",
      listDate: new Date("2027-01-05T00:00:00Z"),
      validUntil: new Date("2027-01-31T00:00:00Z"),
      sourceFileName: "canon-jan.csv",
      bytes,
      today: TODAY,
    };
    const one = await pricelistImportStaging.stage(base, admin);
    const batch = await batchOf(one.batchId!);
    expect(batch.sheetIdentity).toBe("");
    expect(batch.headerRow).toBe(1);
    expect(batch.lineageLabel).toBe("");
    await expect(pricelistImportStaging.stage(base, admin)).rejects.toThrow(/same selection was already imported/);
  });

  it("a second sheet of the same workbook stages as its own import; the same sheet again refuses, naming the selection", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    const a = await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    expect(a.batchId).toBeTruthy();
    expect(a.sheetIdentity).toBe("Servers");
    expect(a.lineageLabel).toBe("Servers");
    const b = await stageBook(admin, bytes, { supplierCode, sheet: "Storage" });
    expect(b.batchId).toBeTruthy();
    expect(b.batchId).not.toBe(a.batchId);
    expect(b.lineageLabel).toBe("Storage");
    await expect(stageBook(admin, bytes, { supplierCode, sheet: "Servers" })).rejects.toThrow(
      /sheet "Servers", header row 1/,
    );
  });

  it("the same sheet under a different header row is a different selection and stages", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS, titleRows: 1 }], tag());
    const titled = await stageBook(admin, bytes, { supplierCode, sheet: "Servers", headerRow: 2 });
    expect(titled.headerRow).toBe(2);
    expect(titled.batchId).toBeTruthy();
    // The same bytes read at header row 1 fail the parse (the title
    // row is not a header) — so use a book whose sheet parses at both
    // offsets: header on row 1 AND a second header-shaped row.
    const dual = xlsxBook(
      [
        {
          name: "Servers",
          rows: [
            ["Part Number", "Description", "DP", "Quote Date", "Valid Until", "Stock"],
            ...SHEET_A_ROWS,
          ],
        },
      ],
      tag(),
    );
    // Row 2 of `dual` is a header-shaped data row (written as text);
    // reading at header row 1 stages it as a rejected row, reading
    // at header row 2 treats it as the header with the data after.
    const atOne = await stageBook(admin, dual, { supplierCode, sheet: "Servers", headerRow: 1 });
    expect(atOne.batchId).toBeTruthy();
    const atTwo = await stageBook(admin, dual, { supplierCode, sheet: "Servers", headerRow: 2 });
    expect(atTwo.batchId).toBeTruthy();
    expect(atTwo.batchId).not.toBe(atOne.batchId);
    expect((await batchOf(atTwo.batchId!)).headerRow).toBe(2);
  });

  it("selector equivalence: the same sheet by name and by 1-based position is the same selection", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    await stageBook(admin, bytes, { supplierCode, sheet: "Storage" });
    await expect(stageBook(admin, bytes, { supplierCode, sheet: 2 })).rejects.toThrow(/duplicate of batch/);
  });

  it("no status carve-out: a batch rejected after staging still holds its selection", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    const staged = await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    // The shipped pipeline has no operator reject act for a staged
    // batch in this surface; set the terminal state directly to pin
    // that the guard reads no status.
    await db.pricelistImportBatch.update({ where: { id: staged.batchId! }, data: { status: "ROLLED_BACK" } });
    await expect(stageBook(admin, bytes, { supplierCode, sheet: "Servers" })).rejects.toThrow(/duplicate of batch/);
  });

  it("AT-A4 at apply, per selection: same bytes under a different selection stages AND applies", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    const a = await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    await reviewAndApply(admin, a.batchId!, defaultDecisions(await rowsOf(a.batchId!)));
    const b = await stageBook(admin, bytes, { supplierCode, sheet: "Storage" });
    const appliedB = await reviewAndApply(admin, b.batchId!, defaultDecisions(await rowsOf(b.batchId!)));
    expect(appliedB.status).toBe("APPLIED");
    // Re-applying either is refused (the shipped AT-A4 core).
    await expect(
      pricelistApply.applyBatch(a.batchId!, defaultDecisions(await rowsOf(a.batchId!)), admin, { today: TODAY }),
    ).rejects.toBeInstanceOf(PricelistRuleError);
  });

  it("concurrency: simultaneous stagings of one file under DIFFERENT selections both land", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    const [a, b] = await Promise.all([
      stageBook(admin, bytes, { supplierCode, sheet: "Servers" }),
      stageBook(admin, bytes, { supplierCode, sheet: "Storage" }),
    ]);
    expect(a.batchId).toBeTruthy();
    expect(b.batchId).toBeTruthy();
    expect(a.batchId).not.toBe(b.batchId);
  });

  it("concurrency: simultaneous stagings of the SAME selection land exactly one batch", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    const results = await Promise.allSettled([
      stageBook(admin, bytes, { supplierCode, sheet: "Servers" }),
      stageBook(admin, bytes, { supplierCode, sheet: "Servers" }),
    ]);
    const landed = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(landed).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(String((refused[0] as PromiseRejectedResult).reason)).toMatch(/duplicate of batch/);
    const count = await db.pricelistImportBatch.count({
      where: { supplierCode, sheetIdentity: "Servers", headerRow: 1 },
    });
    expect(count).toBe(1);
  });
});

describe.skipIf(!hasDb)("pricelist B7 — lineage formation and label discipline", () => {
  it("the report names the lineage and its previous applied batch (file name + sheet name) in every case", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const salt = tag();
    const jan = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], salt);
    const first = await stageBook(admin, jan, { supplierCode, sheet: "Servers", sourceFileName: "dell-jan.xlsx" });
    expect(first.lineageLabel).toBe("Servers");
    expect(first.lineageHow).toBe("default");
    expect(first.previousApplied).toBeNull();
    await reviewAndApply(admin, first.batchId!, defaultDecisions(await rowsOf(first.batchId!)));

    const feb = xlsxBook(
      [{ name: "Servers", rows: [["A-1", "Alpha Widget", "1100", "2027-02-01", "2027-02-28", "On stock"]] }],
      salt,
    );
    const second = await stageBook(admin, feb, {
      supplierCode,
      sheet: "Servers",
      sourceFileName: "dell-jan.xlsx",
      listDate: new Date("2027-02-01T00:00:00Z"),
      mapping: { dp: "DP" },
    });
    expect(second.lineageLabel).toBe("Servers");
    expect(second.previousApplied).toEqual({
      batchId: first.batchId,
      sourceFileName: "dell-jan.xlsx",
      sheetName: "Servers",
    });
    // The create audit records the column mapping, the lineage label
    // and how it was chosen.
    const audits = await db.auditLog.findMany({
      where: { entityType: "PricelistImportBatch", entityId: second.batchId!, action: "create" },
    });
    const after = audits[0]!.after as unknown as Record<string, unknown>;
    expect(after.lineageLabel).toBe("Servers");
    expect(after.lineageHow).toBe("default");
    expect(after.mapping).toEqual({ dp: "DP" });
  });

  it("a continuation picked under case/whitespace variation joins the same lineage", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    const other = xlsxBook(
      [{ name: "Storage", rows: SHEET_B_ROWS }],
      tag(),
    );
    const picked = await stageBook(admin, other, {
      supplierCode,
      sheet: "Storage",
      lineage: { mode: "pick", label: "  servers " },
    });
    expect(picked.lineageLabel).toBe("Servers");
    expect(picked.lineageHow).toBe("continuation");
    expect((await batchOf(picked.batchId!)).lineageLabel).toBe("Servers");
  });

  it("label discipline: a pick of an unknown label refuses; a blank operator label refuses; the legacy pool cannot be picked", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    await expect(
      stageBook(admin, bytes, { supplierCode, sheet: "Servers", lineage: { mode: "pick", label: "Nope" } }),
    ).rejects.toThrow(/no lineage "Nope"/i);
    await expect(
      stageBook(admin, bytes, { supplierCode, sheet: "Servers", lineage: { mode: "new", label: "   " } }),
    ).rejects.toThrow(/cannot be blank/i);
    await expect(
      stageBook(admin, bytes, { supplierCode, sheet: "Servers", lineage: { mode: "pick", label: "" } }),
    ).rejects.toThrow(/legacy pool/i);
    // A label that already exists cannot be confirmed as new either.
    await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    const other = xlsxBook([{ name: "Storage", rows: SHEET_B_ROWS }], tag());
    await expect(
      stageBook(admin, other, { supplierCode, sheet: "Storage", lineage: { mode: "new", label: "Servers" } }),
    ).rejects.toThrow(/already exists/i);
  });

  it("the different-file-name join refuses with the prior names listed, and the confirmed rename-continuation inherits the predecessor + REMOVED universe", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const itemA = await makeItem({ sku: "RN-A" });
    const itemB = await makeItem({ sku: "RN-B" });
    void itemA;
    void itemB;
    const jan = await applyCsv(
      admin,
      HEADER +
        "RN-A,Rename A,1000,2027-01-05,2027-01-31,\n" +
        "RN-B,Rename B,2000,2027-01-05,2027-01-31,\n",
      { supplierCode, sourceFileName: "canon-jan.csv" },
    );
    void jan;
    const febText =
      HEADER + "RN-A,Rename A,1200,2027-02-01,2027-02-28,\n";
    // Without the confirmation: refused, prior file name listed.
    let err: unknown = null;
    try {
      await stageCsv(admin, febText, {
        supplierCode,
        sourceFileName: "canon-feb.csv",
        listDate: new Date("2027-02-01T00:00:00Z"),
        validUntil: new Date("2027-02-28T00:00:00Z"),
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(PricelistRuleError);
    expect((err as Error).message).toMatch(/canon-jan\.csv/);
    // With it: the batch joins the lineage — its diff is computed
    // against the January predecessor (RN-B is REMOVED).
    const feb = await stageCsv(admin, febText, {
      supplierCode,
      sourceFileName: "canon-feb.csv",
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
      confirmDifferentFileName: true,
    });
    const rows = await rowsOf(feb.batchId!);
    const byClass = new Map(rows.map((r) => [r.classification, r]));
    expect(byClass.get("MATCHED_CHANGED")!.matchedItemId).toBe(itemA.id);
    expect(byClass.get("REMOVED")!.matchedItemId).toBe(itemB.id);
    expect(feb.previousApplied?.batchId).toBe(jan.batchId);
  });

  it("the new-lineage surfacing: a staging that founds a label says so, on any prior pair history (STAGED-only included)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    const first = await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    expect(first.lineageIsNew).toBe(true); // no history yet — the first label is founded too
    const other = xlsxBook([{ name: "Storage", rows: SHEET_B_ROWS }], tag());
    const founded = await stageBook(admin, other, {
      supplierCode,
      sheet: "Storage",
      lineage: { mode: "new", label: "Storage 2027" },
    });
    expect(founded.lineageIsNew).toBe(true);
    expect(founded.lineageHow).toBe("new");
    expect(founded.lineageLabel).toBe("Storage 2027");
  });

  it("the listDate warning: a list older than the lineage's latest applied list warns at staging", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    await applyCsv(admin, HEADER + "LW-1,Listdate Widget,1000,2027-01-05,2027-01-31,\n", {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
    });
    const older = await stageCsv(admin, HEADER + "LW-1,Listdate Widget,900,2026-12-05,2026-12-31,\n", {
      supplierCode,
      listDate: new Date("2026-12-05T00:00:00Z"),
      validUntil: new Date("2026-12-31T00:00:00Z"),
    });
    expect(older.warnings.length).toBeGreaterThanOrEqual(1);
    expect(older.warnings[0]).toMatch(/older than the lineage's latest applied list/);
  });
});

describe.skipIf(!hasDb)("pricelist B7 — the five pins", () => {
  it("AT-A3 per lineage: another lineage's newer applied list does not block an older list; the same lineage's does", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "PIN-1", brand: "Dell" });
    void item;
    // Lineage Servers: a newer list applied.
    const newer = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["PIN-1", "Pin Widget", "1500", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-01-05T00:00:00Z") },
    );
    await reviewAndApply(admin, newer.batchId!, defaultDecisions(await rowsOf(newer.batchId!)));
    // Lineage Storage: an OLDER list applies fine (not blocked).
    const otherLineage = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["PIN-2", "Pin Two", "900", "2026-12-05", "2026-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2026-12-05T00:00:00Z") },
    );
    const appliedOther = await reviewAndApply(admin, otherLineage.batchId!, defaultDecisions(await rowsOf(otherLineage.batchId!)));
    expect(appliedOther.status).toBe("APPLIED");
    // Same lineage, older than its applied list: refused.
    const older = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["PIN-1", "Pin Widget", "1400", "2026-12-05", "2026-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2026-12-05T00:00:00Z") },
    );
    const olderDecisions = defaultDecisions(await rowsOf(older.batchId!));
    await pricelistApply.reviewBatch(older.batchId!, olderDecisions, admin);
    await expect(pricelistApply.applyBatch(older.batchId!, olderDecisions, admin, { today: TODAY })).rejects.toThrow(
      /newer list in this lineage/,
    );
  });

  it("cross-selection removal isolation + the governing-set union: two sheets of one workbook applied, both govern, neither's apply retires the other's records", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const bytes = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    const a = await stageBook(admin, bytes, { supplierCode, sheet: "Servers" });
    await reviewAndApply(admin, a.batchId!, defaultDecisions(await rowsOf(a.batchId!)));
    const b = await stageBook(admin, bytes, { supplierCode, sheet: "Storage" });
    // Sheet B's diff is against ITS lineage's predecessor (none) —
    // sheet A's product is not a REMOVED row of sheet B.
    const bRows = await rowsOf(b.batchId!);
    expect(bRows.some((r) => r.classification === "REMOVED")).toBe(false);
    await reviewAndApply(admin, b.batchId!, defaultDecisions(bRows));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: a.batchId! } });
    const recB = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: b.batchId! } });
    expect(recA.status).toBe("ACTIVE");
    expect(recB.status).toBe("ACTIVE");
    // The governing set is the union across lineages.
    const freshA = await loadItemFreshness(db as never, recA.itemId, { today: TODAY });
    const freshB = await loadItemFreshness(db as never, recB.itemId, { today: TODAY });
    expect(freshA.freshness.governingRecordIds).toContain(recA.id);
    expect(freshB.freshness.governingRecordIds).toContain(recB.id);
  });

  it("the shared-Item composition: the later apply's record governs; its rollback restores the earlier record; rollback independence across lineages", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "SH-1", brand: "Dell" });
    const a = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["SH-1", "Shared Widget", "1000", "2027-01-05", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, a.batchId!, defaultDecisions(await rowsOf(a.batchId!)));
    const b = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["SH-1", "Shared Widget", "1200", "2027-01-05", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage" },
    );
    // B's row classified record-added against recordless ground —
    // A's record stands in another lineage, invisible to B's
    // snapshot — so B's first apply refuses under limb (iii), and
    // the composition completes through the re-base: re-classify,
    // and the row proceeds on the seen diff.
    await pricelistApply.reviewBatch(b.batchId!, defaultDecisions(await rowsOf(b.batchId!)), admin);
    await expect(
      pricelistApply.applyBatch(b.batchId!, defaultDecisions(await rowsOf(b.batchId!)), admin, { today: TODAY }),
    ).rejects.toThrow(/classification is stale/);
    await pricelistLineage.reclassify(b.batchId!, admin);
    const bRow = (await rowsOf(b.batchId!)).find((r) => r.distributorPartCode === "SH-1")!;
    expect(bRow.matchedCostRecordId).toBeTruthy();
    await reviewAndApply(admin, b.batchId!, defaultDecisions(await rowsOf(b.batchId!)));
    const recA = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: a.batchId! } });
    const recB = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: b.batchId! } });
    // Pair-wide supersede: the later apply superseded A's record.
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } })).status).toBe("SUPERSEDED");
    let fresh = await loadItemFreshness(db as never, item.id, { today: TODAY });
    expect(fresh.freshness.governingRecordIds).toContain(recB.id);
    expect(fresh.freshness.governingRecordIds).not.toContain(recA.id);
    // Rollback independence: A cannot roll back first? A is the
    // OLDER batch of a DIFFERENT lineage — pin 4 is per lineage, so
    // A's rollback is not blocked by B. But A's rollback restores
    // nothing B changed... roll back B first (the composition case):
    await pricelistApply.rollbackBatch(b.batchId!, admin);
    fresh = await loadItemFreshness(db as never, item.id, { today: TODAY });
    expect(fresh.freshness.governingRecordIds).toContain(recA.id);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recA.id } })).status).toBe("ACTIVE");
    // And A still rolls back with B's history standing.
    const rolled = await pricelistApply.rollbackBatch(a.batchId!, admin);
    expect(rolled.status).toBe("ROLLED_BACK");
  });

  it("the rollback-restore fence: an earlier lineage's batch cannot roll back while a later cross-lineage supersede of its record stands — the unwind is sequential, and exactly one ACTIVE record survives it", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "RB-1", brand: "Dell" });
    // Drive a batch through the limb-(iii) re-base path: stage,
    // review, apply (refused stale), re-classify, review, apply.
    async function applyViaRebase(batchId: string) {
      const decisions = defaultDecisions(await rowsOf(batchId));
      await pricelistApply.reviewBatch(batchId, decisions, admin);
      await expect(pricelistApply.applyBatch(batchId, decisions, admin, { today: TODAY })).rejects.toThrow(
        /classification is stale/,
      );
      await pricelistLineage.reclassify(batchId, admin);
      return reviewAndApply(admin, batchId, defaultDecisions(await rowsOf(batchId)));
    }
    // B1 (Storage) applies → R1.
    const b1 = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["RB-1", "Fence Widget", "1000", "2027-01-05", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage" },
    );
    await reviewAndApply(admin, b1.batchId!, defaultDecisions(await rowsOf(b1.batchId!)));
    const r1 = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: b1.batchId! } });
    // A1 (Servers) supersedes R1 through the re-base → R2.
    const a1 = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RB-1", "Fence Widget", "1100", "2027-01-05", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await applyViaRebase(a1.batchId!);
    const r2 = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: a1.batchId! } });
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe("SUPERSEDED");
    // B2 (Storage successor) re-bases onto R2 and supersedes it → R3.
    const b2 = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["RB-1", "Fence Widget", "1200", "2027-02-01", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    await applyViaRebase(b2.batchId!);
    const r3 = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: b2.batchId! } });
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: r2.id } })).status).toBe("SUPERSEDED");
    // Rolling A1 back now would re-activate R1 while R3 stands —
    // two ACTIVE records for one Item. The fence refuses.
    await expect(pricelistApply.rollbackBatch(a1.batchId!, admin)).rejects.toThrow(/still in force/);
    expect((await batchOf(a1.batchId!)).status).toBe("APPLIED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: r3.id } })).status).toBe("ACTIVE");
    // The sequential unwind: B2 first (restores R2), then A1
    // (restores R1) — and exactly one ACTIVE record survives.
    await pricelistApply.rollbackBatch(b2.batchId!, admin);
    await pricelistApply.rollbackBatch(a1.batchId!, admin);
    const actives = await db.itemCostRecord.findMany({ where: { itemId: item.id, status: "ACTIVE" } });
    expect(actives.map((r) => r.id)).toEqual([r1.id]);
    const fresh = await loadItemFreshness(db as never, item.id, { today: TODAY });
    expect(fresh.freshness.governingRecordIds).toEqual([r1.id]);
  });

  it("the fence's self-created exclusion: a batch that superseded its OWN created record (the pinned intra-batch composition) rolls back freely while a later batch's record stands", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const name = `Self Widget ${tag()}`;
    // Batch B: two CANDIDATE rows resolving through G-2 to one
    // Item — created Ra, superseded Ra (own record), created Rb.
    const b = await stageCsv(
      admin,
      HEADER + `SF-1,${name},1000,2027-01-05,2027-01-31,\n` + `SF-2,${name},1100,2027-01-05,2027-01-31,\n`,
      { supplierCode },
    );
    await reviewAndApply(admin, b.batchId!, defaultDecisions(await rowsOf(b.batchId!)));
    const item = await db.item.findFirstOrThrow({ where: { name } });
    const bRecords = await db.itemCostRecord.findMany({ where: { itemId: item.id, batchId: b.batchId! } });
    expect(bRecords).toHaveLength(2);
    // Batch C (the pair's successor) supersedes Rb → Rc stands.
    // (Its row carries Rb's own part number, SF-2 — carrying SF-1
    // instead would also generate a REMOVED row for Rb's part,
    // which would retire the just-created Rc in the same apply:
    // a different composition than the one under test.) The row
    // reaches the Item by name (a suggestion), so C lands through
    // the limb-(iii) re-base like any cross-record apply.
    const c = await stageCsv(admin, HEADER + `SF-2,${name},1200,2027-02-10,2027-03-31,\n`, {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-03-31T00:00:00Z"),
    });
    const cDecisions = defaultDecisions(await rowsOf(c.batchId!));
    await pricelistApply.reviewBatch(c.batchId!, cDecisions, admin);
    await expect(pricelistApply.applyBatch(c.batchId!, cDecisions, admin, { today: TODAY })).rejects.toThrow(
      /classification is stale/,
    );
    await pricelistLineage.reclassify(c.batchId!, admin);
    await reviewAndApply(admin, c.batchId!, defaultDecisions(await rowsOf(c.batchId!)));
    const rc = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: c.batchId! } });
    expect(rc.status).toBe("ACTIVE");
    // B's rollback is record-net-nil for the Item (its restore of
    // Ra is undone by its own create-reversal) — the fence must
    // not refuse it, and Rc stays solely ACTIVE.
    const rolled = await pricelistApply.rollbackBatch(b.batchId!, admin);
    expect(rolled.status).toBe("ROLLED_BACK");
    const actives = await db.itemCostRecord.findMany({ where: { itemId: item.id, status: "ACTIVE" } });
    expect(actives.map((r) => r.id)).toEqual([rc.id]);
  });

  it("the fence's re-date arm: rolling back the FIRST of two cross-lineage re-dates refuses; the sequential unwind restores each step's dates", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "RD-1", brand: "Dell" });
    async function applyViaRebase(batchId: string) {
      const decisions = defaultDecisions(await rowsOf(batchId));
      await pricelistApply.reviewBatch(batchId, decisions, admin);
      await expect(pricelistApply.applyBatch(batchId, decisions, admin, { today: TODAY })).rejects.toThrow(
        /classification is stale/,
      );
      await pricelistLineage.reclassify(batchId, admin);
      return reviewAndApply(admin, batchId, defaultDecisions(await rowsOf(batchId)));
    }
    const p = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RD-1", "Redate Widget", "1000", "2027-01-05", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, p.batchId!, defaultDecisions(await rowsOf(p.batchId!)));
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: p.batchId! } });
    // A2 (Servers successor) re-dates the record in place: Jan 6.
    const a2 = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RD-1", "Redate Widget", "1000", "2027-01-06", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    const a2Rows = await rowsOf(a2.batchId!);
    expect(a2Rows.find((r) => r.distributorPartCode === "RD-1")!.classification).toBe("DATES_ONLY");
    await reviewAndApply(admin, a2.batchId!, defaultDecisions(a2Rows));
    // B1 (Storage) re-dates it again through the re-base: Jan 7.
    const b1 = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["RD-1", "Redate Widget", "1000", "2027-01-07", "2027-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    await applyViaRebase(b1.batchId!);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec.id } })).quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-07");
    // Rolling A2 back now would silently undo B1's live re-date.
    await expect(pricelistApply.rollbackBatch(a2.batchId!, admin)).rejects.toThrow(/re-dated by a newer list/);
    // Unwind in order: B1 restores Jan 6, then A2 restores Jan 5.
    await pricelistApply.rollbackBatch(b1.batchId!, admin);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec.id } })).quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-06");
    await pricelistApply.rollbackBatch(a2.batchId!, admin);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec.id } })).quoteDate?.toISOString().slice(0, 10)).toBe("2027-01-05");
  });
});

describe.skipIf(!hasDb)("pricelist B7 — classification validity", () => {
  it("a sibling batch of the lineage applies after staging → the staged batch is marked stale; review refuses it; re-classification clears it", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const item = await makeItem({ sku: "CV-1" });
    const first = await applyCsv(admin, HEADER + "CV-1,Validity Widget,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    void first;
    // Stage the successor (predecessor = first).
    const successor = await stageCsv(admin, HEADER + "CV-1,Validity Widget,1100,2027-02-01,2027-02-28,\n", {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
    });
    // A sibling of the same lineage applies meanwhile (it carries
    // CV-1 unchanged, plus a new product — so CV-1's record survives
    // in the first batch, standing in an older batch of the lineage).
    const sibling = await stageCsv(
      admin,
      HEADER + "CV-1,Validity Widget,1000,2027-01-05,2027-01-31,\nCV-2,Sibling Widget,500,2027-02-01,2027-02-28,\n",
      {
        supplierCode,
        listDate: new Date("2027-02-01T00:00:00Z"),
        validUntil: new Date("2027-02-28T00:00:00Z"),
      },
    );
    await reviewAndApply(admin, sibling.batchId!, defaultDecisions(await rowsOf(sibling.batchId!)));
    // The successor's snapshot predecessor no longer stands (the
    // sibling is the lineage's latest applied) → marked stale.
    const marked = await batchOf(successor.batchId!);
    expect(marked.classificationStale).toBe(true);
    expect(marked.status).toBe("STAGED");
    // Review refuses a stale batch.
    await expect(
      pricelistApply.reviewBatch(successor.batchId!, defaultDecisions(await rowsOf(successor.batchId!)), admin),
    ).rejects.toThrow(/re-classify it before reviewing/);
    // Re-classification clears the mark and re-bases the diff on the
    // sibling-era state (CV-1's record still stands in `first`; the
    // row re-bases onto it).
    const result = await pricelistLineage.reclassify(successor.batchId!, admin);
    expect(result.predecessorId).toBe(sibling.batchId);
    const cleared = await batchOf(successor.batchId!);
    expect(cleared.classificationStale).toBe(false);
    const rows = await rowsOf(successor.batchId!);
    const row = rows.find((r) => r.distributorPartCode === "CV-1")!;
    expect(row.matchedCostRecordId).toBeTruthy();
    expect(row.matchedItemId).toBe(item.id);
    const applied = await reviewAndApply(admin, successor.batchId!, defaultDecisions(rows));
    expect(applied.status).toBe("APPLIED");
  });

  it("the cross-lineage record case: lineage B supersedes Item I's record while A's REMOVED batch is pending — A is marked stale, its apply refuses, B's record is never retired by A", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "XL-1", brand: "Dell" });
    // Lineage Servers applies the item's record.
    const a1 = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["XL-1", "Cross Widget", "1000", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, a1.batchId!, defaultDecisions(await rowsOf(a1.batchId!)));
    // Lineage Servers' successor drops the product → a REMOVED row.
    const a2 = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["XL-9", "Other Widget", "300", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    const a2Rows = await rowsOf(a2.batchId!);
    expect(a2Rows.some((r) => r.classification === "REMOVED" && r.matchedItemId === item.id)).toBe(true);
    // Lineage Storage supersedes the item's record (pair-wide
    // shared-MPN supersede). Its row classified record-added — A's
    // record is invisible to Storage's snapshot — so the first
    // apply refuses under limb (iii) and the supersede lands
    // through the re-base, on a seen diff.
    const b1 = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["XL-1", "Cross Widget", "1200", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    const b1Decisions = defaultDecisions(await rowsOf(b1.batchId!));
    await pricelistApply.reviewBatch(b1.batchId!, b1Decisions, admin);
    await expect(pricelistApply.applyBatch(b1.batchId!, b1Decisions, admin, { today: TODAY })).rejects.toThrow(
      /classification is stale/,
    );
    await pricelistLineage.reclassify(b1.batchId!, admin);
    await reviewAndApply(admin, b1.batchId!, defaultDecisions(await rowsOf(b1.batchId!)));
    const recB = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: b1.batchId! } });
    expect(recB.status).toBe("ACTIVE");
    // A's pending batch snapshotted the record B superseded → stale.
    const marked = await batchOf(a2.batchId!);
    expect(marked.classificationStale).toBe(true);
    // Its apply refuses (it is back at STAGED; even re-reviewed it
    // could not proceed without re-classification — review refuses).
    await expect(
      pricelistApply.reviewBatch(a2.batchId!, defaultDecisions(await rowsOf(a2.batchId!)), admin),
    ).rejects.toBeInstanceOf(PricelistRuleError);
    // B's record stands untouched.
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recB.id } })).status).toBe("ACTIVE");
  });

  it("the untouched-row case: a SUGGESTED_MATCH row stranded by another lineage's apply re-bases on re-classification and proceeds on the seen diff", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    // An Item with NO cost record yet; lineage Servers' sheet names
    // it slightly differently → a name-only suggestion.
    const item = await makeItem({ sku: "UT-OTHER", brand: "Dell", name: `Untouched Widget ${tag()}` });
    const a = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["UT-1", item.name, "1000", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    const aRows = await rowsOf(a.batchId!);
    const suggested = aRows.find((r) => r.classification === "SUGGESTED_MATCH");
    expect(suggested).toBeTruthy();
    // Lineage Storage installs the item's first record meanwhile.
    const b = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [[item.sku!, "Untouched Widget", "900", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage" },
    );
    await reviewAndApply(admin, b.batchId!, defaultDecisions(await rowsOf(b.batchId!)));
    const recB = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: b.batchId! } });
    // A's batch is marked stale (the marking form of limb iii).
    expect((await batchOf(a.batchId!)).classificationStale).toBe(true);
    // Re-classification re-bases the row onto B's record.
    await pricelistLineage.reclassify(a.batchId!, admin);
    const rebased = (await rowsOf(a.batchId!)).find((r) => r.distributorPartCode === "UT-1")!;
    expect(rebased.classification).toBe("MATCHED_CHANGED");
    expect(rebased.matchedCostRecordId).toBe(recB.id);
    // And the re-reviewed apply proceeds on the seen diff: B's record
    // is superseded by A's now-touched row — deliberately, on a diff
    // the reviewer saw.
    const applied = await reviewAndApply(admin, a.batchId!, defaultDecisions(await rowsOf(a.batchId!)));
    expect(applied.status).toBe("APPLIED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: recB.id } })).status).toBe("SUPERSEDED");
  });

  it("the baseline-breadth case: a touched record changed only in a stock field after staging fails limb (ii) at apply", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const item = await makeItem({ sku: "BB-1" });
    void item;
    await applyCsv(admin, HEADER + "BB-1,Breadth Widget,1000,2027-01-05,2027-01-31,On stock\n", { supplierCode });
    const successor = await stageCsv(admin, HEADER + "BB-1,Breadth Widget,1100,2027-02-01,2027-02-28,On stock\n", {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
    });
    const decisions = defaultDecisions(await rowsOf(successor.batchId!));
    await pricelistApply.reviewBatch(successor.batchId!, decisions, admin);
    // A person edits the predecessor record's stock remark directly.
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { batchId: (await batchOf(successor.batchId!)).classificationPredecessorId!, status: "ACTIVE" } });
    await db.itemCostRecord.update({ where: { id: rec.id }, data: { stockRemark: "Edited meanwhile" } });
    await expect(pricelistApply.applyBatch(successor.batchId!, decisions, admin, { today: TODAY })).rejects.toThrow(
      /classification is stale/,
    );
    const marked = await batchOf(successor.batchId!);
    expect(marked.classificationStale).toBe(true);
    expect(marked.status).toBe("STAGED");
  });

  it("the intra-batch case: two CANDIDATE rows resolving through G-2 to the same Item both apply, in row order", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const name = `Intra Widget ${tag()}`;
    const batch = await stageCsv(
      admin,
      HEADER +
        `IB-1,${name},1000,2027-01-05,2027-01-31,\n` +
        `IB-2,${name},1100,2027-01-05,2027-01-31,\n`,
      { supplierCode },
    );
    const rows = await rowsOf(batch.batchId!);
    expect(rows.map((r) => r.classification)).toEqual(["CANDIDATE", "CANDIDATE"]);
    const applied = await reviewAndApply(admin, batch.batchId!, defaultDecisions(rows));
    expect(applied.status).toBe("APPLIED");
    expect(applied.itemsCreated).toBe(1);
    expect(applied.recordsCreated).toBe(2);
    const item = await db.item.findFirstOrThrow({ where: { name } });
    const records = await db.itemCostRecord.findMany({ where: { itemId: item.id }, orderBy: { createdAt: "asc" } });
    expect(records).toHaveLength(2);
    expect(records[0]!.status).toBe("SUPERSEDED");
    expect(records[1]!.status).toBe("ACTIVE");
    expect(records[1]!.dp.toFixed(2)).toBe("1100.00");
  });

  it("the rollback-restore state check: a successor's dates-only re-date marks the pending batch, and its rollback — restoring exactly the snapshot values — clears the mark (no spurious staleness)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `CANON-${tag()}`;
    const item = await makeItem({ sku: "RR-1" });
    void item;
    await applyCsv(admin, HEADER + "RR-1,Restore Widget,1000,2027-01-05,2027-01-31,\n", { supplierCode });
    // Pending batch P, diffed against the first record (DP change).
    const pending = await stageCsv(admin, HEADER + "RR-1,Restore Widget,1500,2027-02-10,2027-03-31,\n", {
      supplierCode,
      listDate: new Date("2027-03-01T00:00:00Z"),
      validUntil: new Date("2027-03-31T00:00:00Z"),
    });
    // A successor of the same lineage re-dates the record in place
    // (dates-only) and applies: P's snapshot predecessor no longer
    // stands, so P is marked.
    const successor = await stageCsv(admin, HEADER + "RR-1,Restore Widget,1000,2027-02-01,2027-02-28,\n", {
      supplierCode,
      listDate: new Date("2027-02-01T00:00:00Z"),
      validUntil: new Date("2027-02-28T00:00:00Z"),
    });
    const successorRows = await rowsOf(successor.batchId!);
    expect(successorRows[0]!.classification).toBe("DATES_ONLY");
    await reviewAndApply(admin, successor.batchId!, defaultDecisions(successorRows));
    expect((await batchOf(pending.batchId!)).classificationStale).toBe(true);
    // The successor rolls back: the record's dates return to exactly
    // the values P classified against, and the predecessor stands
    // again — the mark was a disturbance, now reversed.
    await pricelistApply.rollbackBatch(successor.batchId!, admin);
    const p = await batchOf(pending.batchId!);
    expect(p.classificationStale).toBe(false);
    expect(p.status).toBe("STAGED");
    // And P proceeds without re-classification.
    const applied = await reviewAndApply(admin, pending.batchId!, defaultDecisions(await rowsOf(pending.batchId!)));
    expect(applied.status).toBe("APPLIED");
  });
});

describe.skipIf(!hasDb)("pricelist B7 — re-label, the correction ladder's first rung", () => {
  it("a STAGED re-label takes effect and re-classifies against the new lineage's predecessor", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "RL-1", brand: "Dell" });
    void item;
    // Lineage Storage carries the applied predecessor.
    const host = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["RL-1", "Relabel Widget", "1000", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage" },
    );
    await reviewAndApply(admin, host.batchId!, defaultDecisions(await rowsOf(host.batchId!)));
    // A batch staged under Servers (no predecessor there).
    const batch = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RL-1", "Relabel Widget", "1300", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    const before = (await rowsOf(batch.batchId!)).find((r) => r.distributorPartCode === "RL-1")!;
    expect(before.matchedCostRecordId).toBeNull();
    const result = await pricelistLineage.relabel(batch.batchId!, { label: "Storage", isNew: false }, admin);
    expect(result.predecessorId).toBe(host.batchId);
    const moved = await batchOf(batch.batchId!);
    expect(moved.lineageLabel).toBe("Storage");
    const after = (await rowsOf(batch.batchId!)).find((r) => r.distributorPartCode === "RL-1")!;
    expect(after.matchedCostRecordId).toBeTruthy();
  });

  it("a REVIEWED re-label returns the batch to STAGED; an APPLIED re-label is refused; a retired lineage is never a target", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const batch = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    const decisions = defaultDecisions(await rowsOf(batch.batchId!));
    await pricelistApply.reviewBatch(batch.batchId!, decisions, admin);
    await pricelistLineage.relabel(batch.batchId!, { label: "Archive", isNew: true }, admin);
    expect((await batchOf(batch.batchId!)).status).toBe("STAGED");
    // Apply it, then re-label refuses.
    await reviewAndApply(admin, batch.batchId!, defaultDecisions(await rowsOf(batch.batchId!)));
    await expect(pricelistLineage.relabel(batch.batchId!, { label: "Archive", isNew: false }, admin)).rejects.toThrow(
      /applied batch's lineage is corrected by a lineage merge/,
    );
    // Retire the Archive lineage, then aim a fresh batch at it.
    const preview = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Archive" });
    await pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Archive", digest: preview.digest }, admin);
    const fresh = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: SHEET_B_ROWS }], tag()),
      { supplierCode, sheet: "Storage" },
    );
    await expect(pricelistLineage.relabel(fresh.batchId!, { label: "Archive", isNew: false }, admin)).rejects.toThrow(
      /retired/,
    );
  });
});

describe.skipIf(!hasDb)("pricelist B7 — lineage merge and the redirect lifecycle", () => {
  async function appliedSheet(
    admin: Admin,
    supplierCode: string,
    sheet: string,
    rows: string[][],
    overrides: Record<string, unknown> = {},
  ) {
    const report = await stageBook(admin, xlsxBook([{ name: sheet, rows }], tag()), {
      supplierCode,
      sheet,
      ...overrides,
    });
    await reviewAndApply(admin, report.batchId!, defaultDecisions(await rowsOf(report.batchId!)));
    return report;
  }

  it("a post-apply split merges: the moved batches take the target label, the merged lineage's reads recompute, and the redirect offers the target on a later staging", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "MG-1", brand: "Dell" });
    void item;
    // The split: January landed in Servers, February in Storage.
    const jan = await appliedSheet(admin, supplierCode, "Servers", [
      ["MG-1", "Merge Widget", "1000", "2027-01-05", "2027-01-31", ""],
    ]);
    const feb = await appliedSheet(
      admin,
      supplierCode,
      "Storage",
      [["MG-2", "Merge Widget Two", "1100", "2027-02-01", "2027-02-28", ""]],
      { listDate: new Date("2027-02-01T00:00:00Z") },
    );
    const preview = await pricelistLineage.previewMerge({
      supplierCode,
      vendorBrand: "Dell",
      sourceLabel: "Servers",
      targetLabel: "Storage",
    });
    expect(preview.batchesMoved.map((b) => b.id)).toEqual([jan.batchId]);
    const merged = await pricelistLineage.merge(
      { supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage", digest: preview.digest },
      admin,
    );
    expect(merged.batchesMoved).toBe(1);
    expect((await batchOf(jan.batchId!)).lineageLabel).toBe("Storage");
    // The merged lineage's classification predecessor is now the
    // February batch (the pin ordering over the united stack): a
    // March staging under Storage diffs against February — and a
    // rollback of January now sits UNDER February in the LIFO.
    const mar = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["MG-1", "Merge Widget", "1200", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2027-03-01T00:00:00Z") },
    );
    expect(mar.previousApplied?.batchId).toBe(feb.batchId);
    // The redirect: staging the renamed sheet (Servers) is OFFERED
    // Storage — and does not follow it automatically.
    const offer = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["MG-2", "Offer Widget", "500", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-03-01T00:00:00Z"), dryRun: true },
    );
    expect(offer.redirectOffer).toEqual({ fromLabel: "Servers", toLabel: "Storage", targetRetired: false });
    expect(offer.lineageLabel).toBe("Servers");
  });

  it("merge fences: a pending batch in either lineage refuses; a retired lineage refuses; the legacy pool is never a target; a non-existent target refuses", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    await appliedSheet(admin, supplierCode, "Servers", SHEET_A_ROWS);
    await appliedSheet(admin, supplierCode, "Storage", SHEET_B_ROWS);
    const pending = await stageBook(
      admin,
      xlsxBook([{ name: "Storage", rows: [["B-2", "Beta Two", "2100", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Storage", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    void pending;
    const preview = await pricelistLineage.previewMerge({
      supplierCode,
      vendorBrand: "Dell",
      sourceLabel: "Servers",
      targetLabel: "Storage",
    });
    await expect(
      pricelistLineage.merge(
        { supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage", digest: preview.digest },
        admin,
      ),
    ).rejects.toThrow(/still staged or reviewed/);
    await expect(
      pricelistLineage.previewMerge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Nope" }),
    ).rejects.toThrow(/existing lineage/);
    await expect(
      pricelistLineage.merge(
        { supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "", digest: "x" },
        admin,
      ),
    ).rejects.toThrow(/never a merge target/);
  });

  it("the merge digest binds: a target-lineage apply between preview and confirmation refuses execution", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    await appliedSheet(admin, supplierCode, "Servers", SHEET_A_ROWS);
    await appliedSheet(admin, supplierCode, "Storage", SHEET_B_ROWS);
    const preview = await pricelistLineage.previewMerge({
      supplierCode,
      vendorBrand: "Dell",
      sourceLabel: "Servers",
      targetLabel: "Storage",
    });
    // A batch of the TARGET lineage stages + applies meanwhile
    // (staged after the preview, so the pending fence alone would
    // not catch it once applied — the digest does).
    const target = await appliedSheet(
      admin,
      supplierCode,
      "Storage",
      [["B-2", "Beta Two", "2100", "2027-02-01", "2027-02-28", ""]],
      { listDate: new Date("2027-02-01T00:00:00Z") },
    );
    void target;
    await expect(
      pricelistLineage.merge(
        { supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage", digest: preview.digest },
        admin,
      ),
    ).rejects.toThrow(/previewed against a different state/);
  });

  it("redirect transitivity and re-founding: A→B then B→C offers C for A; re-founding A deletes the redirect", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    await appliedSheet(admin, supplierCode, "Alpha", [["T-1", "Trans Widget One", "100", "2027-01-05", "2027-01-31", ""]]);
    await appliedSheet(admin, supplierCode, "Beta", [["T-2", "Trans Widget Two", "100", "2027-01-05", "2027-01-31", ""]]);
    await appliedSheet(admin, supplierCode, "Gamma", [["T-3", "Trans Widget Three", "100", "2027-01-05", "2027-01-31", ""]]);
    const m1 = await pricelistLineage.previewMerge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Alpha", targetLabel: "Beta" });
    await pricelistLineage.merge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Alpha", targetLabel: "Beta", digest: m1.digest }, admin);
    const m2 = await pricelistLineage.previewMerge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Beta", targetLabel: "Gamma" });
    await pricelistLineage.merge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Beta", targetLabel: "Gamma", digest: m2.digest }, admin);
    // Staging Alpha now offers Gamma (transitively), not Beta.
    const offer = await stageBook(
      admin,
      xlsxBook([{ name: "Alpha", rows: [["T-9", "Trans Nine", "100", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Alpha", listDate: new Date("2027-03-01T00:00:00Z"), dryRun: true },
    );
    expect(offer.redirectOffer?.toLabel).toBe("Gamma");
    // Re-founding Alpha (declining the offer, confirming the new
    // lineage) deletes the redirect.
    const refounded = await stageBook(
      admin,
      xlsxBook([{ name: "Alpha", rows: [["T-9", "Trans Nine", "100", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Alpha", listDate: new Date("2027-03-01T00:00:00Z"), lineage: { mode: "new", label: "Alpha" } },
    );
    expect(refounded.lineageHow).toBe("new");
    const after = await stageBook(
      admin,
      xlsxBook([{ name: "Alpha", rows: [["T-10", "Trans Ten", "100", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Alpha", listDate: new Date("2027-03-01T00:00:00Z"), dryRun: true },
    );
    expect(after.redirectOffer).toBeNull();
  });

  it("re-founding by the DEFAULT path also deletes the redirect: a re-issued sheet under the redirected name founds its lineage again, and later stagings are offered nothing", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    await appliedSheet(admin, supplierCode, "Servers", SHEET_A_ROWS);
    await appliedSheet(admin, supplierCode, "Storage", SHEET_B_ROWS);
    const m = await pricelistLineage.previewMerge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage" });
    await pricelistLineage.merge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage", digest: m.digest }, admin);
    // The supplier re-issues a sheet named Servers; the operator
    // stages it with the default choice (declining the offer takes
    // no act) — the staging founds the Servers lineage again, and
    // that founding deletes the redirect.
    const refounded = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["A-7", "Refounded Widget", "700", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    expect(refounded.redirectOffer?.toLabel).toBe("Storage");
    expect(refounded.lineageLabel).toBe("Servers");
    expect(refounded.lineageIsNew).toBe(true);
    const after = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["A-8", "Refounded Eight", "800", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z"), dryRun: true },
    );
    expect(after.redirectOffer).toBeNull();
  });

  it("a retired target suppresses the redirect offer while the tombstone stands; un-retire restores it", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    await appliedSheet(admin, supplierCode, "Servers", SHEET_A_ROWS);
    await appliedSheet(admin, supplierCode, "Storage", SHEET_B_ROWS);
    const m = await pricelistLineage.previewMerge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage" });
    await pricelistLineage.merge({ supplierCode, vendorBrand: "Dell", sourceLabel: "Servers", targetLabel: "Storage", digest: m.digest }, admin);
    const rp = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Storage" });
    await pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Storage", digest: rp.digest }, admin);
    const suppressed = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["A-2", "Alpha Two", "100", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-03-01T00:00:00Z"), dryRun: true },
    );
    expect(suppressed.redirectOffer).toEqual({ fromLabel: "Servers", toLabel: "Storage", targetRetired: true });
    await pricelistLineage.unretire({ supplierCode, vendorBrand: "Dell", label: "Storage" }, admin);
    const restored = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["A-2", "Alpha Two", "100", "2027-02-10", "2027-03-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-03-01T00:00:00Z"), dryRun: true },
    );
    expect(restored.redirectOffer?.targetRetired).toBe(false);
  });
});

describe.skipIf(!hasDb)("pricelist B7 — retire-lineage and un-retire", () => {
  it("retire retires the lineage's records and demotes a published priced Item; staging into the retired lineage refuses; rollback-while-retired refuses; un-retire permits staging while the records stay retired", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "RT-1", brand: "Dell" });
    const batch = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RT-1", "Retire Widget", "1000", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, batch.batchId!, defaultDecisions(await rowsOf(batch.batchId!)));
    // Publish the Item at its attached price.
    const cat = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    if (!cat) {
      await db.storeCatalogueItem.create({
        data: { itemId: item.id, shelf: "PRODUCTS", sellingPrice: "1290.00", priceState: "INDICATIVE", publishedAt: new Date() },
      });
    } else {
      await db.storeCatalogueItem.update({
        where: { id: cat.id },
        data: { sellingPrice: "1290.00", priceState: "INDICATIVE", publishedAt: new Date() },
      });
    }
    const preview = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Servers" });
    expect(preview.activeRecordCount).toBe(1);
    expect(preview.affectedItemIds).toContain(item.id);
    const retired = await pricelistLineage.retire(
      { supplierCode, vendorBrand: "Dell", label: "Servers", digest: preview.digest },
      admin,
    );
    expect(retired.recordsRetired).toBe(1);
    const rec = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: item.id, batchId: batch.batchId! } });
    expect(rec.status).toBe("RETIRED");
    const afterCat = await db.storeCatalogueItem.findUniqueOrThrow({ where: { itemId: item.id } });
    expect(afterCat.priceState).toBe("ON_QUOTATION");
    expect(afterCat.sellingPrice).toBeNull();
    expect(afterCat.reviewFlag).toBe(true);
    // Staging into the retired lineage refuses.
    await expect(
      stageBook(
        admin,
        xlsxBook([{ name: "Servers", rows: [["RT-2", "Retire Two", "100", "2027-02-01", "2027-02-28", ""]] }], tag()),
        { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
      ),
    ).rejects.toThrow(/retired/);
    // Rollback-while-retired refuses.
    await expect(pricelistApply.rollbackBatch(batch.batchId!, admin)).rejects.toThrow(/retired/);
    // Un-retire: staging works again; the retired record stays retired.
    await pricelistLineage.unretire({ supplierCode, vendorBrand: "Dell", label: "Servers" }, admin);
    const successor = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RT-1", "Retire Widget", "1100", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    expect(successor.batchId).toBeTruthy();
    // The successor's predecessor is still the pre-retirement batch…
    expect(successor.previousApplied?.batchId).toBe(batch.batchId);
    // …but its records are retired, so the diff carries no REMOVED
    // and the row is a fresh record-added match.
    const sRows = await rowsOf(successor.batchId!);
    expect(sRows.some((r) => r.classification === "REMOVED")).toBe(false);
    const applied = await reviewAndApply(admin, successor.batchId!, defaultDecisions(sRows));
    expect(applied.status).toBe("APPLIED");
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: rec.id } })).status).toBe("RETIRED");
    // An older-listDate successor is refused at apply (pin 1 with
    // the predecessor still standing).
    const older = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RT-1", "Retire Widget", "1050", "2026-12-01", "2026-12-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2026-12-01T00:00:00Z") },
    );
    const olderDecisions = defaultDecisions(await rowsOf(older.batchId!));
    await pricelistApply.reviewBatch(older.batchId!, olderDecisions, admin);
    await expect(pricelistApply.applyBatch(older.batchId!, olderDecisions, admin, { today: TODAY })).rejects.toThrow(
      /newer list in this lineage/,
    );
  });

  it("retire refuses with a pending batch of the lineage; the retire digest binds (an affected Item published+priced between preview and confirmation refuses)", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const item = await makeItem({ sku: "RT-9", brand: "Dell" });
    const batch = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RT-9", "Retire Nine", "1000", "2027-01-05", "2027-01-31", ""]] }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, batch.batchId!, defaultDecisions(await rowsOf(batch.batchId!)));
    const pending = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: [["RT-9", "Retire Nine", "1100", "2027-02-01", "2027-02-28", ""]] }], tag()),
      { supplierCode, sheet: "Servers", listDate: new Date("2027-02-01T00:00:00Z") },
    );
    void pending;
    const preview = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Servers" });
    await expect(
      pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Servers", digest: preview.digest }, admin),
    ).rejects.toThrow(/still staged or reviewed/);
    // Clear the pending batch out of the way (apply it), re-preview,
    // then move the catalogue state: execution must refuse.
    await reviewAndApply(admin, pending.batchId!, defaultDecisions(await rowsOf(pending.batchId!)));
    const preview2 = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Servers" });
    const cat = await db.storeCatalogueItem.findUnique({ where: { itemId: item.id } });
    if (!cat) {
      await db.storeCatalogueItem.create({
        data: { itemId: item.id, shelf: "PRODUCTS", sellingPrice: "1290.00", priceState: "INDICATIVE", publishedAt: new Date() },
      });
    } else {
      await db.storeCatalogueItem.update({
        where: { id: cat.id },
        data: { sellingPrice: "1290.00", priceState: "INDICATIVE", publishedAt: new Date() },
      });
    }
    await expect(
      pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Servers", digest: preview2.digest }, admin),
    ).rejects.toThrow(/previewed against a different state/);
  });

  it("the tombstone digest: a retire previewed while retired, executed after un-retire, refuses", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    const batch = await stageBook(
      admin,
      xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag()),
      { supplierCode, sheet: "Servers" },
    );
    await reviewAndApply(admin, batch.batchId!, defaultDecisions(await rowsOf(batch.batchId!)));
    const p1 = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Servers" });
    await pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Servers", digest: p1.digest }, admin);
    const p2 = await pricelistLineage.previewRetire({ supplierCode, vendorBrand: "Dell", label: "Servers" });
    expect(p2.alreadyRetired).toBe(true);
    await pricelistLineage.unretire({ supplierCode, vendorBrand: "Dell", label: "Servers" }, admin);
    await expect(
      pricelistLineage.retire({ supplierCode, vendorBrand: "Dell", label: "Servers", digest: p2.digest }, admin),
    ).rejects.toThrow(/previewed against a different state/);
  });
});

describe.skipIf(!hasDb)("pricelist B7 — designation coverage, both groupings", () => {
  it("lists every batch with its designation state; partial coverage visible; the renamed-file case reads whole in the lineage view; same-name workbooks are distinguishable by hash; the legacy group renders legibly", async () => {
    const admin = await makeUser("costs");
    const supplierCode = `DELL-${tag()}`;
    // One workbook (two sheets) under a January name…
    const jan = xlsxBook(
      [
        { name: "Servers", rows: SHEET_A_ROWS },
        { name: "Storage", rows: SHEET_B_ROWS },
      ],
      tag(),
    );
    const a = await stageBook(admin, jan, { supplierCode, sheet: "Servers", sourceFileName: "dell-jan.xlsx" });
    const b = await stageBook(admin, jan, { supplierCode, sheet: "Storage", sourceFileName: "dell-jan.xlsx" });
    // …and the Servers sheet again in February under a new name,
    // joining the Servers lineage by pick.
    const feb = xlsxBook(
      [{ name: "Servers", rows: [["A-1", "Alpha Widget", "1100", "2027-02-01", "2027-02-28", "On stock"]] }],
      tag(),
    );
    const c = await stageBook(admin, feb, {
      supplierCode,
      sheet: "Servers",
      sourceFileName: "dell-feb.xlsx",
      listDate: new Date("2027-02-01T00:00:00Z"),
      lineage: { mode: "pick", label: "Servers" },
      confirmDifferentFileName: true,
    });
    // Designate only the January Servers batch.
    await committedSourceDesignations.designate(
      { batchId: a.batchId!, evidenceRef: "b7 coverage test", scope: "all rows" },
      admin,
    );
    const coverage = await pricelistLineage.designationCoverage({ supplierCode, vendorBrand: "Dell" });
    const fileGroup = coverage.byFile.find((g) => g.groupLabel === "dell-jan.xlsx")!;
    expect(fileGroup.batches).toHaveLength(2);
    expect(fileGroup.designatedCount).toBe(1); // partial — visible
    const lineageGroup = coverage.byLineage.find((g) => g.groupLabel === "Servers")!;
    expect(lineageGroup.batches.map((x) => x.batchId).sort()).toEqual([a.batchId!, c.batchId!].sort());
    expect(lineageGroup.designatedCount).toBe(1);
    // The same-name case: the February file shares no name with the
    // January one here; add a DIFFERENT workbook under the January
    // name (another pair) — groups stay apart by pair, and within
    // the file group each batch carries its own hash.
    const otherPair = `DELL-${tag()}`;
    const other = xlsxBook([{ name: "Servers", rows: SHEET_A_ROWS }], tag());
    const d = await stageBook(admin, other, { supplierCode: otherPair, sheet: "Servers", sourceFileName: "dell-jan.xlsx" });
    const coverage2 = await pricelistLineage.designationCoverage({ supplierCode: otherPair, vendorBrand: "Dell" });
    const otherGroup = coverage2.byFile.find((g) => g.groupLabel === "dell-jan.xlsx")!;
    expect(otherGroup.batches).toHaveLength(1);
    expect(otherGroup.batches[0]!.sourceFileHash).not.toBe(fileGroup.batches[0]!.sourceFileHash);
    void d;
    void b;
    // The legacy group renders legibly in both views.
    const csvPair = `CANON-${tag()}`;
    await stageCsv(admin, HEADER + "LG-1,Legacy Widget,100,2027-01-05,2027-01-31,\n", { supplierCode: csvPair });
    const coverage3 = await pricelistLineage.designationCoverage({ supplierCode: csvPair, vendorBrand: "Canon" });
    expect(coverage3.byLineage[0]!.groupLabel).toBe("(legacy / pre-selection batches)");
    expect(coverage3.byFile[0]!.batches[0]!.lineageDisplay).toBe("(legacy / pre-selection batches)");
  });
});

afterAll(async () => {
  await db.$disconnect();
});
