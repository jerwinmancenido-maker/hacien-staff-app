// Phase 3 fix round (F1): the Finder palette's stale-response guard.
//
// The palette refetches on every keystroke (debounced). Before the fix
// the in-flight fetch was aborted only when the NEXT debounce timer
// fired, and the response handler had no currency check — a slower
// earlier response could paint (clickable) results for a stale query
// under the current one. The orchestration now lives in
// createLatestSearch; these tests drive it with manually-resolved
// fetches and pin that only the latest search can ever deliver.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLatestSearch } from "@/lib/search/latest-search";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("F1 latest-search guard", () => {
  it("delivers only the latest query's response when replies land out of order", async () => {
    const pending = new Map<string, Deferred<string>>();
    const searcher = createLatestSearch((q: string) => {
      const d = deferred<string>();
      pending.set(q, d);
      return d.promise;
    });
    const first = searcher.search("ab");
    const second = searcher.search("abc");
    // The newer query answers first, the stale one after — the exact
    // ordering that used to paint "ab" results under "abc".
    pending.get("abc")!.resolve("results for abc");
    await expect(second).resolves.toEqual({ status: "ok", value: "results for abc" });
    pending.get("ab")!.resolve("results for ab");
    await expect(first).resolves.toEqual({ status: "stale" });
  });

  it("aborts the previous fetch the moment a newer search starts", async () => {
    const signals: AbortSignal[] = [];
    const searcher = createLatestSearch((_q: string, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<string>(() => {});
    });
    void searcher.search("ab");
    expect(signals[0]?.aborted).toBe(false);
    void searcher.search("abc");
    expect(signals[0]?.aborted).toBe(true);
  });

  it("cancel() drops an in-flight response (query cleared / palette closed)", async () => {
    const d = deferred<string>();
    const searcher = createLatestSearch(() => d.promise);
    const result = searcher.search("ab");
    searcher.cancel();
    d.resolve("too late");
    await expect(result).resolves.toEqual({ status: "stale" });
  });

  it("a failure while still latest is an error; a failure after supersede is stale", async () => {
    const rounds = [deferred<string>(), deferred<string>()];
    let call = 0;
    const searcher = createLatestSearch(() => rounds[call++]!.promise);
    const first = searcher.search("ab");
    const second = searcher.search("abc");
    rounds[0]!.reject(new Error("aborted"));
    await expect(first).resolves.toEqual({ status: "stale" });
    rounds[1]!.reject(new Error("network down"));
    const secondResult = await second;
    expect(secondResult.status).toBe("error");
  });
});

describe("F1 palette wiring", () => {
  const palette = readFileSync(join(process.cwd(), "src/components/FinderPalette.tsx"), "utf8");

  it("the palette fetches through the latest-search runner and cancels on effect cleanup", () => {
    expect(palette).toContain("createLatestSearch");
    expect(palette).toContain("search.cancel()");
    expect(palette).toContain("/api/search?q=");
  });
});
