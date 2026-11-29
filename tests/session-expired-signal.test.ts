import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAction } from "@/lib/actions";
import { ForbiddenError } from "@/lib/auth/current-user";
import { SESSION_EXPIRED_MESSAGE } from "@/lib/validation/forms";

// Finding 1355: a form save refused because the session expired used to ride
// the auth guard's redirect("/login") out of the action — the browser landed
// on a bare sign-in page with no explanation and the typed entries lost.
// runAction now converts ONLY that redirect into a form state; the form
// stays mounted, keeps its entries, and the flag raises the session banner.

function redirectError(destination: string) {
  const e = new Error("NEXT_REDIRECT") as Error & { digest: string };
  e.digest = `NEXT_REDIRECT;replace;${destination};307;`;
  return e;
}

describe("runAction — session-expired save refusal (finding 1355)", () => {
  it("converts the signed-out guard's /login redirect into a session-expired form state", async () => {
    const state = await runAction(async () => {
      throw redirectError("/login");
    });
    expect(state.sessionExpired).toBe(true);
    expect(state.message).toBe(SESSION_EXPIRED_MESSAGE);
    expect(state.ok).toBeUndefined();
  });

  it("still rethrows a success redirect to the saved record", async () => {
    await expect(
      runAction(async () => {
        throw redirectError("/customers/cmx123");
      }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("/customers/cmx123") });
  });

  it("still rethrows a redirect to /login that is not the guard's plain target", async () => {
    await expect(
      runAction(async () => {
        throw redirectError("/login-help");
      }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("/login-help") });
  });

  it("still converts known rule errors to a plain message, with no session flag", async () => {
    const state = await runAction(async () => {
      throw new ForbiddenError();
    });
    expect(state.sessionExpired).toBeUndefined();
    expect(state.message).toBeTruthy();
  });

  it("passes a normal returned state through untouched", async () => {
    const ok = { ok: true, message: "Saved." };
    await expect(runAction(async () => ok)).resolves.toBe(ok);
  });

  it("rethrows non-redirect errors untouched", async () => {
    const boom = new Error("db down");
    await expect(
      runAction(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });
});

describe("session-expired signal wiring (finding 1355)", () => {
  const hook = readFileSync(join(process.cwd(), "src/components/useFormAction.ts"), "utf8");
  const banner = readFileSync(join(process.cwd(), "src/components/SessionExpiredBanner.tsx"), "utf8");
  const confirm = readFileSync(join(process.cwd(), "src/components/ConfirmAction.tsx"), "utf8");
  const layout = readFileSync(join(process.cwd(), "src/app/(app)/layout.tsx"), "utf8");

  it("the shared form hook raises the signal from the returned state", () => {
    expect(hook).toContain("state.sessionExpired");
    expect(hook).toContain("SESSION_EXPIRED_EVENT");
    expect(hook).toContain("useSessionExpiredSignal(state)");
  });

  it("ConfirmAction — the other shared FormState consumer — raises it too", () => {
    expect(confirm).toContain("useSessionExpiredSignal(state)");
  });

  it("the banner carries the sign-in path and the alert marker", () => {
    expect(banner).toContain('data-session-expired');
    expect(banner).toContain('href="/login"');
    expect(banner).toContain('target="_blank"');
    expect(banner).toContain('role="alert"');
    expect(banner).toContain("usePathname");
  });

  it("the app layout mounts the banner once", () => {
    expect(layout).toContain("<SessionExpiredBanner />");
  });
});
