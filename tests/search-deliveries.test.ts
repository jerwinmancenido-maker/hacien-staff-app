// Step 5 task 6.1 fix round (finding 200, cold-review Finding 1): service-level
// tests for the REAL searchDeliveries in src/lib/services/deliveries.ts.
// The group tests (tests/search-groups.test.ts) mock the deliveries service
// boundary, so they cannot pin the service's own behaviour. Here ONLY the
// Prisma client (db.delivery.findMany) is mocked — the codebase's established
// db-mock pattern (see tests/services.test.ts) — with a small in-memory fake
// that honours the where / orderBy / take arguments the service passes, so
// the parsed-serial variant matching, the DB OR + in-memory filter, the
// void -> "Void" derivation, the caps and the exact-serial precision rules
// are all exercised against the shipped function.

import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeRow = {
  id: string;
  drNumber: string;
  deliveryDate: Date;
  createdAt: Date;
  voidedAt: Date | null;
  salesOrder: { id: string; number: string; customer: { name: string } };
};

const fake = vi.hoisted(() => {
  process.env.SESSION_SECRET ??= "test-secret-at-least-16-chars";
  const state = { rows: [] as FakeRow[] };
  const contains = (hay: string, needle: string) => hay.toLowerCase().includes(needle.toLowerCase());
  const matchCond = (r: FakeRow, c: Record<string, never>): boolean => {
    const cond = c as {
      drNumber?: { contains?: string };
      salesOrder?: { number?: { contains?: string }; customer?: { name?: { contains?: string } } };
    };
    if (cond.drNumber?.contains != null) return contains(r.drNumber, cond.drNumber.contains);
    if (cond.salesOrder?.number?.contains != null) return contains(r.salesOrder.number, cond.salesOrder.number.contains);
    if (cond.salesOrder?.customer?.name?.contains != null)
      return contains(r.salesOrder.customer.name, cond.salesOrder.customer.name.contains);
    return false;
  };
  const client = {
    delivery: {
      async findMany(args: {
        where?: { drNumber?: { in?: string[] }; OR?: Record<string, never>[] };
        take?: number;
      }) {
        let out = [...state.rows];
        const where = args.where ?? {};
        if (where.drNumber?.in) {
          const spellings = where.drNumber.in;
          out = out.filter((r) => spellings.includes(r.drNumber));
        } else if (Array.isArray(where.OR)) {
          const or = where.OR;
          out = out.filter((r) => or.some((c) => matchCond(r, c)));
        }
        out.sort(
          (a, b) => b.deliveryDate.getTime() - a.deliveryDate.getTime() || b.createdAt.getTime() - a.createdAt.getTime(),
        );
        if (args.take != null) out = out.slice(0, args.take);
        return out;
      },
    },
  };
  return { state, client };
});

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: fake.client,
}));
vi.mock("@/lib/mailer", () => ({
  appUrl: (p: string) => `http://test${p}`,
  getMailer: () => ({ send: async () => undefined }),
}));

const { searchDeliveries } = await import("@/lib/services/deliveries");

let n = 0;
function delivery(
  drNumber: string,
  opts: { date?: string; voided?: boolean; soNumber?: string; customer?: string } = {},
): FakeRow {
  n += 1;
  const d = new Date(opts.date ?? "2026-11-01T00:00:00Z");
  return {
    id: `d${n}`,
    drNumber,
    deliveryDate: d,
    createdAt: d,
    voidedAt: opts.voided ? new Date("2026-11-02T00:00:00Z") : null,
    salesOrder: {
      id: `so${n}`,
      number: opts.soNumber ?? "SO-2026-1000",
      customer: { name: opts.customer ?? "Acme Corp" },
    },
  };
}

beforeEach(() => {
  fake.state.rows = [];
  n = 0;
});

describe("searchDeliveries — parsed-serial variant matching", () => {
  it('finds a stored "DR-5" by the padded query "DR-005"', async () => {
    fake.state.rows = [delivery("DR-5")];
    const res = await searchDeliveries("DR-005");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ drNumber: "DR-5", status: "Delivered" });
  });

  it('finds a stored "DR-5" by the bare query "5"', async () => {
    fake.state.rows = [delivery("DR-5")];
    const res = await searchDeliveries("5");
    expect(res.map((r) => r.drNumber)).toEqual(["DR-5"]);
  });

  it('finds a stored "DR-5" by the exact query "DR-5"', async () => {
    fake.state.rows = [delivery("DR-5")];
    const res = await searchDeliveries("DR-5");
    expect(res.map((r) => r.drNumber)).toEqual(["DR-5"]);
  });

  it('finds a stored "DR-005" by the bare query "5"', async () => {
    fake.state.rows = [delivery("DR-005")];
    const res = await searchDeliveries("5");
    expect(res.map((r) => r.drNumber)).toEqual(["DR-005"]);
  });

  it("returns nothing for a non-matching serial", async () => {
    fake.state.rows = [delivery("DR-5"), delivery("DR-8")];
    expect(await searchDeliveries("DR-999")).toEqual([]);
  });
});

describe("searchDeliveries — status, SO number, customer name, cap", () => {
  it('returns a voided delivery with status "Void"', async () => {
    fake.state.rows = [delivery("DR-5", { voided: true })];
    const res = await searchDeliveries("DR-5");
    expect(res).toHaveLength(1);
    expect(res[0]!.status).toBe("Void");
  });

  it("matches by sales-order number", async () => {
    fake.state.rows = [delivery("DR-8", { soNumber: "SO-2026-7777" })];
    const res = await searchDeliveries("SO-2026-7777");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ drNumber: "DR-8", salesOrderNumber: "SO-2026-7777" });
  });

  it("matches by customer name", async () => {
    fake.state.rows = [delivery("DR-8", { customer: "Juan Dela Cruz Trading" })];
    const res = await searchDeliveries("Juan Dela Cruz");
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ drNumber: "DR-8", customerName: "Juan Dela Cruz Trading" });
  });

  it("caps the result at 25 rows", async () => {
    fake.state.rows = Array.from({ length: 30 }, (_, i) =>
      delivery(`DR-${100 + i}`, { date: `2026-11-${String(1 + (i % 28)).padStart(2, "0")}T00:00:00Z` }),
    );
    const res = await searchDeliveries("Acme");
    expect(res).toHaveLength(25);
  });
});

describe("searchDeliveries — exact-serial precision (fix round)", () => {
  it("an exact serial older than 50 broad matches is still returned", async () => {
    const broad = Array.from({ length: 60 }, (_, i) =>
      delivery(`DR-${500 + i}`, { date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() }),
    );
    const exact = delivery("DR-5", { date: "2020-01-01T00:00:00Z" });
    fake.state.rows = [...broad, exact];
    const res = await searchDeliveries("5");
    expect(res.map((r) => r.drNumber)).toContain("DR-5");
  });

  it("the exact serial sorts before newer substring matches", async () => {
    fake.state.rows = [
      delivery("DR-15", { date: "2026-12-01T00:00:00Z" }),
      delivery("DR-5", { date: "2026-01-01T00:00:00Z" }),
    ];
    const res = await searchDeliveries("5");
    expect(res.map((r) => r.drNumber)).toEqual(["DR-5", "DR-15"]);
  });
});
