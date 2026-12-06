// Leads intake PR 1 against MySQL 8 (TEST_DATABASE_URL): the LEAD series
// allocates LEAD-YYYY-NNNNNN with padding 6 and a yearly reset, a failed
// create rolls the counter back with its transaction, and the Lead +
// LeadStatusEvent tables round-trip. Years are fresh per run (fixtures),
// so suites can share one test database without cleaning it.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { allocateDocNumber, ensureSeries } from "@/lib/documents/series";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import { freshYear, tag } from "./fixtures";

const fmt = DEFAULT_SETTINGS.numbering.lead;

describe.skipIf(!env.hasDb)("LEAD series allocation", () => {
  it("allocates LEAD-YYYY-NNNNNN in order, padding 6", async () => {
    const year = await freshYear();
    await ensureSeries(db, "LEAD", year, fmt);
    const first = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year, fmt));
    const second = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year, fmt));
    expect(first).toBe(`LEAD-${year}-000001`);
    expect(second).toBe(`LEAD-${year}-000002`);
  });

  it("resets the counter each year", async () => {
    const year = await freshYear();
    await ensureSeries(db, "LEAD", year, fmt);
    await ensureSeries(db, "LEAD", year + 1, fmt);
    const a = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year, fmt));
    const b = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year + 1, fmt));
    expect(a).toBe(`LEAD-${year}-000001`);
    expect(b).toBe(`LEAD-${year + 1}-000001`);
  });

  it("rolls the counter back when the creating transaction fails", async () => {
    const year = await freshYear();
    await ensureSeries(db, "LEAD", year, fmt);
    await expect(
      db.$transaction(async (tx) => {
        await allocateDocNumber(tx, "LEAD", year, fmt);
        throw new Error("simulated failed create");
      }),
    ).rejects.toThrow("simulated failed create");
    const next = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year, fmt));
    expect(next).toBe(`LEAD-${year}-000001`);
  });
});

describe.skipIf(!env.hasDb)("Lead tables", () => {
  it("stores a lead with its first status event and reads it back", async () => {
    const year = await freshYear();
    await ensureSeries(db, "LEAD", year, fmt);
    const number = await db.$transaction((tx) => allocateDocNumber(tx, "LEAD", year, fmt));
    const t = tag();
    const lead = await db.lead.create({
      data: {
        number,
        submissionType: "RFQ",
        name: `Lead Buyer ${t}`,
        email: `lead-${t}@example.com`,
        phone: "09171234567",
        companyName: `Lead Co ${t}`,
        businessAddress: "",
        message: "Please quote 10 units.",
        sourceSurface: "WEBSITE",
        antiSpamState: "ASSERTED_UNVERIFIED",
        antiSpamJson: { passed: true, source: "website-server-action" },
        payloadJson: { type: "Universal RFQ Gateway Submission", name: `Lead Buyer ${t}` },
        dedupeKey: `lead-test-${t}`,
        statusEvents: { create: { status: "RECEIVED" } },
      },
      include: { statusEvents: true },
    });
    expect(lead.status).toBe("RECEIVED");
    expect(lead.statusEvents).toHaveLength(1);
    expect(lead.statusEvents[0]?.status).toBe("RECEIVED");

    const readBack = await db.lead.findUnique({ where: { number } });
    expect(readBack?.companyName).toBe(`Lead Co ${t}`);
    expect(readBack?.possibleDuplicate).toBe(false);
  });

  it("refuses a second lead with the same dedupeKey (permanent dedupe anchor)", async () => {
    const t = tag();
    const base = {
      submissionType: "CONTACT" as const,
      name: `Dedupe ${t}`,
      businessAddress: "",
      message: "hi",
      sourceSurface: "WEBSITE",
      antiSpamState: "NOT_ASSERTED",
      payloadJson: { type: "Contact Inquiry" },
      dedupeKey: `lead-dedupe-${t}`,
    };
    await db.lead.create({ data: { ...base, number: `LEAD-2099-${t.slice(0, 6)}`.slice(0, 40) } });
    await expect(db.lead.create({ data: { ...base, number: `LEAD-2099-x${t.slice(0, 5)}` } })).rejects.toMatchObject({
      code: "P2002",
    });
  });
});
