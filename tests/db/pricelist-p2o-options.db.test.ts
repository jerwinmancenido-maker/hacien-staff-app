import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

// Slice P2-O acceptance (plan §12, AT-P4b's mechanics half) against
// a real database, staging the REAL Dell/Lenovo server sheets: the
// option rows land in the deferred Phase B as option-flagged Items
// with their own cost records and option links to their compatible
// units — never as catalogue listings; a mixed batch applies in two
// phases under two digest-bound decision sets; the §8 fence holds at
// the database (a later standalone row with an option's code creates
// its own listing; a later option row matches the option Item); and
// rollback dispositions follow §8.1 exactly (a unit batch's rollback
// leaves links untouched; an option batch's rollback voids ITS
// links; rollback-all voids every link — voided, never deleted).
//
// Runs only when TEST_DATABASE_URL is set AND the rehearsal
// workbooks are on disk (server rehearsal folder or local mirror);
// the corpus is distributor-confidential and never committed.

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  }
});

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

const CANDIDATE_DIRS = [
  process.env.PRICELIST_FIXTURE_DIR,
  "/srv/muse/hacien/audit-srv/rehearsal-lists",
  path.join(homedir(), "workspace/hacien/rehearsal-lists-2026-12-13"),
].filter((d): d is string => Boolean(d));
const FIXTURE_DIR = CANDIDATE_DIRS.find((d) => existsSync(d) && readdirSync(d).some((f) => f.endsWith(".xlsx")));

const DELL_FILE = "Bridge-Distribution-Dell-Servers-Nov2026.xlsx";
const LENOVO_FILE = "VST-ECS-Lenovo-ThinkSystem-Servers-Nov2026.xlsx";
const TODAY = new Date("2026-12-15T00:00:00Z");

describe.skipIf(!TEST_DATABASE_URL || !FIXTURE_DIR)("P2-O options — Phase B apply, the fence, and §8.1 rollback (AT-P4b)", () => {
  let db: typeof import("../../src/lib/db").db;
  let pricelistApply: typeof import("../../src/lib/pricelist/apply").pricelistApply;
  let pricelistImportStaging: typeof import("../../src/lib/pricelist/import/stage").pricelistImportStaging;
  let pricelistConfirm: typeof import("../../src/lib/pricelist/confirm").pricelistConfirm;
  let listSheets: typeof import("../../src/lib/pricelist/import/xlsx").listSheets;
  let resolveImportLimits: typeof import("../../src/lib/pricelist/import-limits").resolveImportLimits;
  let makeUser: typeof import("./fixtures").makeUser;
  let tag: typeof import("./fixtures").tag;
  let actor: Awaited<ReturnType<typeof import("./fixtures").makeUser>>;
  let DELL_SUP: string;
  let LENOVO_SUP: string;

  const batches: Record<string, string> = {};

  function workbookBytes(file: string): Uint8Array {
    return new Uint8Array(readFileSync(path.join(FIXTURE_DIR!, file)));
  }

  function sheetNamed(file: string, prefix: string): string {
    const names = listSheets(Buffer.from(workbookBytes(file)), resolveImportLimits()).map((s) => s.name);
    const hit = names.find((n) => n.startsWith(prefix));
    if (!hit) throw new Error(`sheet ${prefix}* not in ${file}: ${names.join(", ")}`);
    return hit;
  }

  async function stageSheet(
    key: string,
    file: string,
    sheetPrefix: string,
    headerRow: number,
    supplierCode: string,
    brand: string,
    listDate: string,
    validUntil: string,
  ): Promise<string> {
    const report = await pricelistImportStaging.stage(
      {
        supplierCode,
        vendorBrand: brand,
        sourceFileName: file,
        bytes: workbookBytes(file),
        sheet: sheetNamed(file, sheetPrefix),
        headerRow,
        profile: "server-block",
        listDate: new Date(`${listDate}T00:00:00Z`),
        validUntil: new Date(`${validUntil}T00:00:00Z`),
        today: TODAY,
      },
      actor,
    );
    if (!report.batchId) throw new Error(`staging ${key} produced no batch`);
    batches[key] = report.batchId;
    return report.batchId;
  }

  type RowT = Awaited<ReturnType<typeof db.pricelistImportRow.findMany>>[number];

  async function rowsOf(batchId: string): Promise<RowT[]> {
    return db.pricelistImportRow.findMany({ where: { batchId }, orderBy: { rowNumber: "asc" } });
  }

  /** Emulates the §7.4 decision generator for one phase of a batch:
   * every row of the phase is decided (rejected rows are decided
   * skip — the review requires an explicit decision for them);
   * candidates and near-matches create their Item; named part codes
   * can be forced to skip (the repeat-occurrence discipline). */
  function decisionsFor(rows: RowT[], phase: "A" | "B", skipCodes: string[] = []) {
    return {
      rows: rows
        .filter((r) => (phase === "B" ? r.optionAttach : !r.optionAttach))
        .map((r) => {
          if (r.classification === "REJECTED" || skipCodes.includes(r.distributorPartCode ?? "")) {
            return { rowId: r.id, action: "skip" as const };
          }
          if (r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH") {
            return { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } };
          }
          return { rowId: r.id, action: "apply" as const };
        }),
    };
  }

  const phaseBDecisions: Record<string, ReturnType<typeof decisionsFor>> = {};
  const governedOptionKeys = new Set<string>();

  /** The §7.4 generator's Phase B set, programme-aware: working
   * from the classification report's governing-occurrence
   * designation, each distinct option identity is decided apply in
   * exactly ONE batch — its governing occurrence — and every repeat
   * occurrence is decided skip. Computed once per batch, in
   * programme order, and the same object is reused for the review
   * and the apply (the set is digest-bound). For these server
   * sheets the part code alone is the option identity (the census
   * dedupes on it — see the real-files suite). */
  function phaseBFor(key: string, rows: RowT[], supplierCode: string) {
    const decisions = {
      rows: rows
        .filter((r) => r.optionAttach)
        .map((r) => {
          if (r.classification === "REJECTED") return { rowId: r.id, action: "skip" as const };
          if (r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH") {
            const identity = `${supplierCode}|${r.distributorPartCode ?? r.name ?? ""}`;
            if (governedOptionKeys.has(identity)) return { rowId: r.id, action: "skip" as const };
            governedOptionKeys.add(identity);
            return { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } };
          }
          return { rowId: r.id, action: "apply" as const };
        }),
    };
    phaseBDecisions[key] = decisions;
    return decisions;
  }

  async function itemBySku(sku: string) {
    return db.item.findFirst({ where: { sku } });
  }

  // This suite's own world, for the counts that follow. Other
  // suites share the test DB and the runner's file order is not
  // guaranteed (the P2-X suite, sequenced first in one gate, left
  // option Items and links that failed this suite's global counts),
  // and the house no-delete rule means no suite can remove rows --
  // so global counts are not this suite's to assert. Its own
  // option Items are exactly those carrying a cost record from one
  // of its batches; its own links are those stamped with one of
  // its batch ids.
  const suiteBatchIds = () => Object.values(batches).filter((v): v is string => Boolean(v));
  async function ownOptionItems() {
    return db.item.findMany({
      where: { isOption: true, costRecords: { some: { batchId: { in: suiteBatchIds() } } } },
      select: { id: true },
    });
  }

  beforeAll(async () => {
    ({ db } = await import("../../src/lib/db"));
    ({ pricelistApply } = await import("../../src/lib/pricelist/apply"));
    ({ pricelistImportStaging } = await import("../../src/lib/pricelist/import/stage"));
    ({ pricelistConfirm } = await import("../../src/lib/pricelist/confirm"));
    ({ listSheets } = await import("../../src/lib/pricelist/import/xlsx"));
    ({ resolveImportLimits } = await import("../../src/lib/pricelist/import-limits"));
    ({ makeUser, tag } = await import("./fixtures"));
    actor = await makeUser("costs");
    const t = tag();
    DELL_SUP = `BRIDGE-${t}`;
    LENOVO_SUP = `VST-${t}`;
  });

  it("stages the Dell T160 + R470 and Lenovo ST45 sheets with option rows marked from the sheet structure", async () => {
    await stageSheet("t160", DELL_FILE, "T160", 6, DELL_SUP, "Dell", "2026-11-15", "2026-12-31");
    await stageSheet("r470", DELL_FILE, "R470", 6, DELL_SUP, "Dell", "2026-11-15", "2026-12-31");
    await stageSheet("st45", LENOVO_FILE, "ST45", 9, LENOVO_SUP, "Lenovo", "2026-11-20", "2027-02-28");

    const t160 = await rowsOf(batches.t160!);
    const t160Priced = t160.filter((r) => r.classification !== "REJECTED" && (r.dp !== null || r.checkPrice));
    expect(t160Priced.filter((r) => !r.optionAttach)).toHaveLength(2);
    expect(t160Priced.filter((r) => r.optionAttach)).toHaveLength(11);
    expect(t160.filter((r) => r.optionAttach).every((r) => r.rowClass === "compatibility")).toBe(true);

    const r470 = await rowsOf(batches.r470!);
    const r470Priced = r470.filter((r) => r.classification !== "REJECTED" && (r.dp !== null || r.checkPrice));
    expect(r470Priced.filter((r) => !r.optionAttach)).toHaveLength(1);
    expect(r470Priced.filter((r) => r.optionAttach)).toHaveLength(10);

    const st45 = await rowsOf(batches.st45!);
    const st45Priced = st45.filter((r) => r.classification !== "REJECTED" && (r.dp !== null || r.checkPrice));
    expect(st45Priced.filter((r) => !r.optionAttach)).toHaveLength(1);
    expect(st45Priced.filter((r) => r.optionAttach)).toHaveLength(13);

    // The cross-sheet option: 25381 at ₱13,000 on T160, ₱12,500 on R470.
    const calT160 = t160.find((r) => r.distributorPartCode === "25381");
    const calR470 = r470.find((r) => r.distributorPartCode === "25381");
    expect(calT160?.optionAttach).toBe(true);
    expect(Number(calT160?.dp)).toBe(13000);
    expect(Number(calR470?.dp)).toBe(12500);
  });

  it("refuses wrong-phase decision sets, a firm Phase B decision, and a Phase B apply before Phase A", async () => {
    await stageSheet("t560", DELL_FILE, "T560", 6, DELL_SUP, "Dell", "2026-11-15", "2026-12-31");
    const rows = await rowsOf(batches.t560!);
    const optionRow = rows.find((r) => r.optionAttach && r.classification !== "REJECTED")!;
    const unitRow = rows.find((r) => !r.optionAttach && r.classification !== "REJECTED")!;

    // A Phase A set naming an option row is refused.
    await expect(
      pricelistApply.reviewBatch(batches.t560!, { rows: [{ rowId: optionRow.id, action: "skip" }] }, actor),
    ).rejects.toThrow(/Phase B/);
    // A Phase B set naming a unit row is refused.
    await expect(
      pricelistApply.reviewBatchPhaseB(batches.t560!, { rows: [{ rowId: unitRow.id, action: "skip" }] }, actor),
    ).rejects.toThrow(/Phase A/);
    // A firm decision inside a Phase B set is refused.
    await expect(
      pricelistApply.reviewBatchPhaseB(
        batches.t560!,
        { rows: [{ rowId: optionRow.id, action: "apply", createItem: { unit: "pc" }, firm: true }] },
        actor,
      ),
    ).rejects.toThrow(/firm/i);
    // A valid Phase B review records fine while STAGED — but its
    // apply refuses until the batch's Phase A apply has run.
    const bDecisions = decisionsFor(rows, "B");
    await pricelistApply.reviewBatchPhaseB(batches.t560!, bDecisions, actor);
    await expect(pricelistApply.applyBatchPhaseB(batches.t560!, bDecisions, actor)).rejects.toThrow(/Phase A apply/);
    const batch = await db.pricelistImportBatch.findUnique({ where: { id: batches.t560! } });
    expect(batch?.status).toBe("STAGED");
  });

  it("applies Phase A for the three sheets (Phase B review recorded before AND after the Phase A review)", async () => {
    // T160: Phase B reviewed first, then Phase A.
    const t160Rows = await rowsOf(batches.t160!);
    await pricelistApply.reviewBatchPhaseB(batches.t160!, phaseBFor("t160", t160Rows, DELL_SUP), actor);
    await pricelistApply.reviewBatch(batches.t160!, decisionsFor(t160Rows, "A"), actor);
    await pricelistApply.applyBatch(batches.t160!, decisionsFor(t160Rows, "A"), actor);

    // R470: Phase A reviewed first, then Phase B (the set is
    // recorded while the batch is REVIEWED).
    const r470Rows = await rowsOf(batches.r470!);
    await pricelistApply.reviewBatch(batches.r470!, decisionsFor(r470Rows, "A"), actor);
    await pricelistApply.reviewBatchPhaseB(batches.r470!, phaseBFor("r470", r470Rows, DELL_SUP), actor);
    await pricelistApply.applyBatch(batches.r470!, decisionsFor(r470Rows, "A"), actor);

    // ST45: Phase B reviewed first.
    const st45Rows = await rowsOf(batches.st45!);
    await pricelistApply.reviewBatchPhaseB(batches.st45!, phaseBFor("st45", st45Rows, LENOVO_SUP), actor);
    await pricelistApply.reviewBatch(batches.st45!, decisionsFor(st45Rows, "A"), actor);
    await pricelistApply.applyBatch(batches.st45!, decisionsFor(st45Rows, "A"), actor);

    for (const key of ["t160", "r470", "st45"] as const) {
      const batch = await db.pricelistImportBatch.findUnique({ where: { id: batches[key]! } });
      expect(batch?.status).toBe("APPLIED");
    }
    // No option Item exists yet in this suite's world — Phase B
    // has not run on any of its batches.
    expect(await ownOptionItems()).toHaveLength(0);
  });

  it("applies Phase B: option Items at their governing DP, links incl. the cross-batch forward link, no catalogue records", async () => {
    const t160Rows = await rowsOf(batches.t160!);
    const t160UnitRows = t160Rows.filter((r) => !r.optionAttach && r.classification !== "REJECTED" && r.dp !== null);
    const t160Units = await Promise.all(t160UnitRows.map((r) => itemBySku(r.distributorPartCode!)));
    const r470Rows = await rowsOf(batches.r470!);
    const r470Unit = await itemBySku(r470Rows.find((r) => !r.optionAttach && r.dp !== null)!.distributorPartCode!);
    expect(t160Units.every(Boolean)).toBe(true);
    expect(r470Unit).toBeTruthy();

    const report = await pricelistApply.applyBatchPhaseB(batches.t160!, phaseBDecisions.t160!, actor);
    expect(report.itemsCreated).toBe(11);
    expect(report.unresolvedLinks).toEqual([]);

    const cal = await itemBySku("25381");
    expect(cal?.isOption).toBe(true);
    const calRecord = await db.itemCostRecord.findFirst({
      where: { itemId: cal!.id, status: "ACTIVE" },
    });
    expect(Number(calRecord?.dp)).toBe(13000);

    // The forward link: 25381 occurs on R470 too, whose unit applied
    // in Phase A before this Phase B ran — the option links to all
    // three units, and the links sit in T160's journal segment.
    const calLinks = await db.itemOptionLink.findMany({ where: { optionItemId: cal!.id } });
    expect(calLinks.map((l) => l.unitItemId).sort()).toEqual(
      [...t160Units.map((u) => u!.id), r470Unit!.id].sort(),
    );
    expect(calLinks.every((l) => l.batchId === batches.t160 && l.voidedAt === null)).toBe(true);
    expect(calLinks.every((l) => l.note !== null && l.note !== "")).toBe(true);

    // R470's Phase B: its 25381 occurrence was decided skip (the
    // repeat-occurrence discipline) — the governing record stands.
    const r470Report = await pricelistApply.applyBatchPhaseB(batches.r470!, phaseBDecisions.r470!, actor);
    expect(r470Report.itemsCreated).toBeGreaterThan(0);
    const calAfter = await db.itemCostRecord.findFirst({
      where: { itemId: cal!.id, status: "ACTIVE" },
    });
    expect(calAfter?.id).toBe(calRecord?.id);
    expect(Number(calAfter?.dp)).toBe(13000);
    // Links R470 created sit in R470's own journal segment (§8.1).
    const r470Links = await db.itemOptionLink.findMany({ where: { batchId: batches.r470 } });
    expect(r470Links.length).toBe(r470Report.linksCreated);
    expect(r470Links.length).toBeGreaterThan(0);

    // ST45's Phase B: 13 option products, each linked to its unit.
    const st45Rows = await rowsOf(batches.st45!);
    const st45Report = await pricelistApply.applyBatchPhaseB(batches.st45!, phaseBDecisions.st45!, actor);
    expect(st45Report.itemsCreated).toBe(13);
    expect(st45Report.linksCreated).toBe(13);
    expect(st45Report.unresolvedLinks).toEqual([]);

    // No option Item in this suite's world carries a catalogue record.
    const optionItems = await ownOptionItems();
    expect(optionItems.length).toBe(11 + r470Report.itemsCreated + 13);
    expect(
      await db.storeCatalogueItem.count({ where: { itemId: { in: optionItems.map((i) => i.id) } } }),
    ).toBe(0);
    // A second Phase B apply on the same batch is refused.
    await expect(
      pricelistApply.applyBatchPhaseB(batches.st45!, phaseBDecisions.st45!, actor),
    ).rejects.toThrow(/already applied/);
  });

  it("the fence at the database: a standalone 25381 row creates its OWN Item; R260's option row matches the option Item", async () => {
    const calBefore = await itemBySku("25381");
    const calRecordsBefore = await db.itemCostRecord.count({ where: { itemId: calBefore!.id } });

    // A later standalone list (CSV, no server-block profile) with the
    // option's code: classified as its own candidate, never attached.
    const csv = [
      "Part Code,Description,Dealer Price",
      `P2O-RUN-${tag()},P2-O run marker,1`,
      "25381,Windows Server Device CAL,13500",
    ].join("\n");
    const csvReport = await pricelistImportStaging.stage(
      {
        supplierCode: DELL_SUP,
        vendorBrand: "Dell",
        sourceFileName: "standalone-cal.csv",
        bytes: new TextEncoder().encode(csv),
        listDate: new Date("2026-12-01T00:00:00Z"),
        validUntil: new Date("2027-01-31T00:00:00Z"),
        today: TODAY,
      },
      actor,
    );
    if (!csvReport.batchId) throw new Error("CSV staging produced no batch");
    batches.csv = csvReport.batchId;
    const csvRows = await rowsOf(csvReport.batchId);
    const csvCal = csvRows.find((r) => r.distributorPartCode === "25381")!;
    expect(csvCal.optionAttach).toBe(false);
    expect(csvCal.classification).toBe("CANDIDATE");
    expect(csvCal.matchedItemId).toBeNull();
    const csvDecisions = {
      rows: csvRows.map((r) =>
        r.classification === "REJECTED"
          ? { rowId: r.id, action: "skip" as const }
          : r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH"
            ? { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } }
            : { rowId: r.id, action: "apply" as const },
      ),
    };
    await pricelistApply.reviewBatch(csvReport.batchId, csvDecisions, actor);
    await pricelistApply.applyBatch(csvReport.batchId, csvDecisions, actor);
    const standaloneCal = await db.item.findFirst({
      where: { isOption: false, costRecords: { some: { batchId: csvReport.batchId, distributorPartCode: "25381" } } },
    });
    expect(standaloneCal).toBeTruthy();
    expect(standaloneCal?.id).not.toBe(calBefore?.id);
    // The option Item was not touched by the standalone apply.
    expect(await db.itemCostRecord.count({ where: { itemId: calBefore!.id } })).toBe(calRecordsBefore);

    // R260's option row for the same code matches the OPTION Item
    // through its composed identity.
    await stageSheet("r260", DELL_FILE, "R260", 6, DELL_SUP, "Dell", "2026-12-01", "2027-01-31");
    const r260Rows = await rowsOf(batches.r260!);
    const r260Cal = r260Rows.find((r) => r.distributorPartCode === "25381")!;
    expect(r260Cal.optionAttach).toBe(true);
    expect(r260Cal.matchedItemId).toBe(calBefore?.id);
    expect(["MATCHED_CHANGED", "DATES_ONLY", "MATCHED_UNCHANGED"]).toContain(r260Cal.classification);

    // Phase B for R260: every one of its option rows is a REPEAT
    // occurrence (§7.3) — T160's and R470's Phase B applies already
    // created every option Item R260 carries — so the generator
    // decides them all skip, the Phase B apply lands nothing, and
    // the governing records stand untouched. The final Phase B set
    // is recorded before the Phase A apply (a Phase B review cannot
    // be recorded once APPLIED).
    const r260BDecisions = {
      rows: r260Rows
        .filter((r) => r.optionAttach)
        .map((r) => ({ rowId: r.id, action: "skip" as const })),
    };
    await pricelistApply.reviewBatchPhaseB(batches.r260!, r260BDecisions, actor);
    const r260ADecisions = decisionsFor(r260Rows, "A");
    await pricelistApply.reviewBatch(batches.r260!, r260ADecisions, actor);
    await pricelistApply.applyBatch(batches.r260!, r260ADecisions, actor);
    const r260BReport = await pricelistApply.applyBatchPhaseB(batches.r260!, r260BDecisions, actor);
    expect(r260BReport.itemsCreated).toBe(0);
    expect(r260BReport.linksCreated).toBe(0);
    // Still exactly ONE option Item for the CAL code, its ACTIVE
    // record still T160's at ₱13,000 with T160's dates.
    expect(await db.item.count({ where: { isOption: true, sku: "25381" } })).toBe(1);
    const activeRecords = await db.itemCostRecord.findMany({
      where: { itemId: calBefore!.id, status: "ACTIVE" },
    });
    expect(activeRecords).toHaveLength(1);
    expect(Number(activeRecords[0]?.dp)).toBe(13000);
    expect(activeRecords[0]?.validUntil?.toISOString()).toBe("2026-12-31T00:00:00.000Z");
  });

  it("rollback dispositions follow §8.1: unit batch leaves links, option batch voids its own, rollback-all voids every link", async () => {
    const linksBefore = await db.itemOptionLink.findMany({ where: { batchId: { in: suiteBatchIds() } } });
    expect(linksBefore.length).toBeGreaterThan(0);
    expect(linksBefore.every((l) => l.voidedAt === null)).toBe(true);
    const t160LinkCount = linksBefore.filter((l) => l.batchId === batches.t160).length;

    // Rolling back R470 (a batch whose Phase A created a unit that
    // T160's links point at) voids R470's OWN links only.
    await pricelistApply.rollbackBatch(batches.r470!, actor);
    const afterR470 = await db.itemOptionLink.findMany({ where: { batchId: { in: suiteBatchIds() } } });
    expect(afterR470.filter((l) => l.batchId === batches.t160).every((l) => l.voidedAt === null)).toBe(true);
    expect(afterR470.filter((l) => l.batchId === batches.t160)).toHaveLength(t160LinkCount);
    expect(afterR470.filter((l) => l.batchId === batches.r470).every((l) => l.voidedAt !== null)).toBe(true);
    // The R470 unit Item itself is never deleted by rollback.
    const r470Rows = await rowsOf(batches.r470!);
    const r470UnitItem = await itemBySku(r470Rows.find((r) => !r.optionAttach && r.dp !== null)!.distributorPartCode!);
    expect(r470UnitItem).toBeTruthy();

    // Rollback-all: every remaining batch unwinds; every link ends
    // voided, none deleted, and option Items hold no ACTIVE record.
    await pricelistApply.rollbackBatch(batches.t160!, actor);
    await pricelistApply.rollbackBatch(batches.r260!, actor);
    await pricelistApply.rollbackBatch(batches.st45!, actor);
    const afterAllLinks = await db.itemOptionLink.findMany({ where: { batchId: { in: suiteBatchIds() } } });
    expect(afterAllLinks).toHaveLength(linksBefore.length);
    expect(afterAllLinks.every((l) => l.voidedAt !== null)).toBe(true);
    const optionItems = await ownOptionItems();
    expect(
      await db.itemCostRecord.count({
        where: { itemId: { in: optionItems.map((i) => i.id) }, status: "ACTIVE" },
      }),
    ).toBe(0);
  });

  it("panel M1: a cross-lineage attach interleave rolled back in forward order leaves no ACTIVE record from a dead batch", async () => {
    const sup = `M1-${tag()}`;
    const head = "Part Code,Description,Dealer Price";
    const stageCsvLocal = async (file: string, body: string, label: string): Promise<string> => {
      const report = await pricelistImportStaging.stage(
        {
          supplierCode: sup,
          vendorBrand: "Canon",
          sourceFileName: file,
          bytes: new TextEncoder().encode(body),
          listDate: new Date("2026-11-05T00:00:00Z"),
          validUntil: new Date("2026-12-31T00:00:00Z"),
          today: TODAY,
          lineage: { mode: "new", label },
        },
        actor,
      );
      if (!report.batchId) throw new Error("staging produced no batch");
      return report.batchId;
    };
    const applyAll = (rows: RowT[], attach?: { rowId: string; itemId: string }) => ({
      rows: rows.map((r) => {
        if (r.classification === "REJECTED") return { rowId: r.id, action: "skip" as const };
        if (attach && r.id === attach.rowId) {
          return { rowId: r.id, action: "apply" as const, attachToItemId: attach.itemId };
        }
        if (r.classification === "SUGGESTED_MATCH") return { rowId: r.id, action: "skip" as const };
        if (r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH") {
          return { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } };
        }
        return { rowId: r.id, action: "apply" as const };
      }),
    });

    // Batch X (its own lineage) creates the Widget + its record.
    const xBatch = await stageCsvLocal(
      "m1-a.csv",
      [head, `M1-RUN-${tag()},run marker,1`, "M1W-1,Attach Widget,100"].join("\n"),
      "M1-GEN-A",
    );
    const xDecisions = applyAll(await rowsOf(xBatch));
    await pricelistApply.reviewBatch(xBatch, xDecisions, actor);
    await pricelistApply.applyBatch(xBatch, xDecisions, actor);
    const widget = await db.item.findFirstOrThrow({
      where: { costRecords: { some: { batchId: xBatch, distributorPartCode: "M1W-1" } } },
    });
    const r1 = await db.itemCostRecord.findFirstOrThrow({ where: { itemId: widget.id, batchId: xBatch } });
    expect(r1.status).toBe("ACTIVE");

    // Batch Y (a DIFFERENT lineage of the same pair): a same-name,
    // different-code row is a suggested match — the person's attach
    // decision supersedes X's record from Y's journal.
    const yBatch = await stageCsvLocal(
      "m1-b.csv",
      [head, `M1-RUN-${tag()},run marker,1`, "M1W-2,Attach Widget,150"].join("\n"),
      "M1-GEN-B",
    );
    const yRows = await rowsOf(yBatch);
    const yRow = yRows.find((r) => r.distributorPartCode === "M1W-2")!;
    expect(yRow.classification).toBe("SUGGESTED_MATCH");
    const yDecisions = applyAll(yRows, { rowId: yRow.id, itemId: widget.id });
    await pricelistApply.reviewBatch(yBatch, yDecisions, actor);
    await pricelistApply.applyBatch(yBatch, yDecisions, actor);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe("SUPERSEDED");

    // The interleave: X rolls back FIRST (per-lineage LIFO does not
    // see Y), then Y. Y's superseded-reversal must not resurrect
    // X's record — X no longer stands.
    await pricelistApply.rollbackBatch(xBatch, actor);
    await pricelistApply.rollbackBatch(yBatch, actor);
    expect((await db.itemCostRecord.findUniqueOrThrow({ where: { id: r1.id } })).status).toBe("RETIRED");
    expect(await db.itemCostRecord.count({ where: { itemId: widget.id, status: "ACTIVE" } })).toBe(0);
  });

  it("panel M3: a configured check-price product's successor row matches its record-less Item — no duplicate", async () => {
    const sup = `M3-${tag()}`;
    const head = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock";
    const stageCsvLocal = async (file: string, body: string, confirmDifferentFileName = false): Promise<string> => {
      const report = await pricelistImportStaging.stage(
        {
          supplierCode: sup,
          vendorBrand: "Canon",
          sourceFileName: file,
          bytes: new TextEncoder().encode(body),
          listDate: new Date("2026-11-05T00:00:00Z"),
          validUntil: new Date("2026-12-31T00:00:00Z"),
          today: TODAY,
          confirmDifferentFileName,
        },
        actor,
      );
      if (!report.batchId) throw new Error("staging produced no batch");
      return report.batchId;
    };
    const applyAll = (rows: RowT[]) => ({
      rows: rows.map((r) => {
        if (r.classification === "REJECTED") return { rowId: r.id, action: "skip" as const };
        if (r.classification === "SUGGESTED_MATCH") return { rowId: r.id, action: "skip" as const };
        if (r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH") {
          return { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } };
        }
        return { rowId: r.id, action: "apply" as const };
      }),
    });

    // List 1: one code in two configurations, both check-price —
    // two record-less Items with composed (suffixed) SKUs.
    const list1 = await stageCsvLocal(
      "m3-list.csv",
      [
        head,
        `M3-RUN-${tag()},run marker,,,1,2026-11-05,2026-12-31,`,
        "M3W-1,Check Price Widget,,Cfg A,Price upon request,2026-11-05,2026-12-31,",
        "M3W-1,Check Price Widget,,Cfg B,Price upon request,2026-11-05,2026-12-31,",
      ].join("\n"),
    );
    const list1Decisions = applyAll(await rowsOf(list1));
    await pricelistApply.reviewBatch(list1, list1Decisions, actor);
    await pricelistApply.applyBatch(list1, list1Decisions, actor);
    // (The composed SKUs are the normalised "M3W1-CFG-A/B" — the
    // stored identity's partCode is the exact handle.)
    const created = (await db.item.findMany({ where: { name: { contains: "Check Price Widget" } } })).filter(
      (i) => (i.pricelistIdentity as { partCode?: string } | null)?.partCode === "M3W-1",
    );
    expect(created).toHaveLength(2);
    expect(await db.itemCostRecord.count({ where: { itemId: { in: created.map((i) => i.id) } } })).toBe(0);
    const itemB = created.find(
      (i) => (i.pricelistIdentity as { configKey?: string } | null)?.configKey === "cfg b",
    );
    expect(itemB).toBeTruthy();

    // List 2 (the successor): the Cfg B row again. It must match
    // the record-less Item through its stored identity — and its
    // apply must not mint a duplicate.
    const list2 = await stageCsvLocal(
      "m3-list-v2.csv",
      [
        head,
        `M3-RUN-${tag()},run marker,,,1,2026-11-05,2026-12-31,`,
        "M3W-1,Check Price Widget,,Cfg B,Price upon request,2026-11-05,2026-12-31,",
      ].join("\n"),
      true,
    );
    const list2Rows = await rowsOf(list2);
    const successor = list2Rows.find((r) => r.distributorPartCode === "M3W-1")!;
    expect(successor.matchedItemId).toBe(itemB!.id);
    expect(successor.classification).toBe("MATCHED_CHANGED");
    const list2Decisions = applyAll(list2Rows);
    await pricelistApply.reviewBatch(list2, list2Decisions, actor);
    await pricelistApply.applyBatch(list2, list2Decisions, actor);
    expect(
      (await db.item.findMany({ where: { name: { contains: "Check Price Widget" } } })).filter(
        (i) => (i.pricelistIdentity as { partCode?: string } | null)?.partCode === "M3W-1",
      ),
    ).toHaveLength(2);
  });

  it("panel N1: a name-colliding standalone row never attaches to a record-less option Item — it creates its own listing", async () => {
    const sup = `N1-${tag()}`;
    // The post-Phase-B state of a check-price OPTION product: an
    // option-flagged Item carrying its composed identity snapshot
    // (panel M3) and NO cost record — its DP was "price upon
    // request". Before the M3 snapshot existed, this Item's derived
    // identity was too weak to be hit by Phase A's resolutions; the
    // snapshot arms them, so the §8 fence must exclude the Item
    // explicitly (panel N1).
    const optionItem = await db.item.create({
      data: {
        name: "N1 Widget Cfg B",
        brand: "Canon",
        kind: "GOODS",
        unit: "pc",
        sku: "N1W1-CFG-B",
        details: null,
        defaultUnitPrice: null,
        active: true,
        isOption: true,
        pricelistIdentity: {
          codeKey: "N1W1",
          configKey: "cfg b",
          partCode: "N1W-1",
          model: null,
          rowClass: "compatibility",
        },
      },
    });

    // A later standalone list carrying the same product as priced
    // standalone rows: same code, same configuration, and a create
    // name that collides exactly with the option Item's name — so
    // the G-2 pre-create key hits the option Item and only the
    // fence keeps the row off it. The duplicate second row rides
    // as the in-batch CONFLICT case (its winner search reads the
    // same identity map).
    const head = "Part Number,Description,Model,Configuration,DP,Quote Date,Valid Until,Stock";
    const body = [
      head,
      `N1-RUN-${tag()},run marker,,,1,2026-11-05,2026-12-31,`,
      "N1W-1,N1 Widget,,Cfg B,5000,2026-11-05,2026-12-31,",
      "N1W-1,N1 Widget,,Cfg B,5500,2026-11-05,2026-12-31,",
    ].join("\n");
    const report = await pricelistImportStaging.stage(
      {
        supplierCode: sup,
        vendorBrand: "Canon",
        sourceFileName: "n1-list.csv",
        bytes: new TextEncoder().encode(body),
        listDate: new Date("2026-11-05T00:00:00Z"),
        validUntil: new Date("2026-12-31T00:00:00Z"),
        today: TODAY,
      },
      actor,
    );
    if (!report.batchId) throw new Error("N1 staging produced no batch");
    const batchId = report.batchId;
    const rows = await rowsOf(batchId);
    const widgetRows = rows.filter((r) => r.distributorPartCode === "N1W-1");
    expect(widgetRows).toHaveLength(2);
    for (const r of widgetRows) {
      expect(r.optionAttach).toBe(false);
      // Classification is fenced too: neither row points at the
      // option Item.
      expect(r.matchedItemId).toBeNull();
    }
    // The generator's conflict discipline: only the winning row
    // applies, the other is skipped — a conflict is never
    // auto-picked. Here the CONFLICT row is the winner, so its
    // apply exercises BOTH armed resolutions: the in-batch winner
    // search and (finding no standalone winner) the G-2 create
    // path, each reading the identity map the snapshot feeds.
    const [firstWidget, conflictWidget] = widgetRows;
    expect(firstWidget?.classification).toBe("CANDIDATE");
    expect(conflictWidget?.classification).toBe("CONFLICT");
    const decisions = {
      rows: rows.map((r) => {
        if (r.id === firstWidget?.id) return { rowId: r.id, action: "skip" as const };
        if (r.id === conflictWidget?.id) {
          return {
            rowId: r.id,
            action: "apply" as const,
            createItem: { unit: "pc", name: "N1 Widget Cfg B" },
          };
        }
        if (r.classification === "REJECTED" || r.classification === "SUGGESTED_MATCH") {
          return { rowId: r.id, action: "skip" as const };
        }
        if (r.classification === "CANDIDATE" || r.classification === "NEAR_MATCH") {
          return { rowId: r.id, action: "apply" as const, createItem: { unit: "pc" } };
        }
        return { rowId: r.id, action: "apply" as const };
      }),
    };
    await pricelistApply.reviewBatch(batchId, decisions, actor);
    await pricelistApply.applyBatch(batchId, decisions, actor);

    // The fence held at apply: the option Item gained NO record.
    expect(await db.itemCostRecord.count({ where: { itemId: optionItem.id } })).toBe(0);
    // The standalone rows landed on their OWN new Item, which
    // carries an ACTIVE record from this batch.
    const standalone = await db.item.findFirst({
      where: {
        isOption: false,
        costRecords: { some: { batchId, distributorPartCode: "N1W-1" } },
      },
    });
    expect(standalone).toBeTruthy();
    expect(standalone?.id).not.toBe(optionItem.id);
    expect(
      await db.itemCostRecord.count({ where: { itemId: standalone!.id, status: "ACTIVE" } }),
    ).toBeGreaterThan(0);
  });

  it("bulk-confirm refuses an option row — options are decided in the Phase B set", async () => {
    await stageSheet("t360", DELL_FILE, "T360", 6, DELL_SUP, "Dell", "2026-11-15", "2026-12-31");
    const surface = await pricelistConfirm.listConfirmable(batches.t360!);
    const rows = await rowsOf(batches.t360!);
    const anOptionRow = rows.find((r) => r.optionAttach && r.classification !== "REJECTED")!;
    // The surface marks the row as an option row.
    const surfaceRow = surface.find((r) => r.rowId === anOptionRow.id);
    if (surfaceRow) expect(surfaceRow.optionAttach).toBe(true);
    await expect(pricelistConfirm.confirmMatches(batches.t360!, [anOptionRow.id], actor)).rejects.toThrow(
      /Phase B/,
    );
  });
});
