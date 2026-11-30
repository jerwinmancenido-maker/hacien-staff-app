// Finding 1365 (fix plan F-7): the supplier "Did you mean" service runs
// against the real database. Runs on MySQL 8 (TEST_DATABASE_URL);
// skipped locally.

import { describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => {
  const url = process.env.TEST_DATABASE_URL;
  if (url) process.env.DATABASE_URL = url;
  return { hasDb: !!url };
});

import { db } from "@/lib/db";
import { suggestSuppliersByName } from "@/lib/services/companies";
import { tag } from "./fixtures";

describe("supplier name suggestions (db)", () => {
  it("suggests an active supplier behind a spelling variant; never an inactive one", async () => {
    if (!env.hasDb) return;
    const t = tag();
    const active = await db.supplier.create({ data: { name: `Zulmore Trading ${t}`, taxType: "VAT" } });
    const inactive = await db.supplier.create({ data: { name: `Zulmore Inactive ${t}`, taxType: "VAT", active: false } });

    const out = await suggestSuppliersByName(`Zullmore Trading ${t}`);
    expect(out.map((s) => s.id)).toContain(active.id);
    expect(out.map((s) => s.id)).not.toContain(inactive.id);
    expect(out.find((s) => s.id === active.id)?.name).toBe(`Zulmore Trading ${t}`);
  });

  it("document-shaped queries get no suggestions", async () => {
    if (!env.hasDb) return;
    expect(await suggestSuppliersByName("PO-2026-0004")).toEqual([]);
    expect(await suggestSuppliersByName("0919 111 2222")).toEqual([]);
  });
});
