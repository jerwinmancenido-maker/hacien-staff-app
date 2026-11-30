import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SESSION_EXPIRED_EVENT,
  SESSION_RESTORED_EVENT,
  signalSessionExpired,
} from "@/components/useFormAction";
import { SESSION_EXPIRED_MESSAGE, type FormState } from "@/lib/validation/forms";

// Bugbot High (actions.ts:45) on the Release 11 batch: runAction already
// returns { sessionExpired: true } when a session dies mid-action, and the
// form consumers raise the SessionExpiredBanner from it — but the shared
// useTransition consumers (QuoteActions / PoActions menus, the approval
// inbox rows, the shared VoidDialog) read only res.message, so an expired
// session left one small red line and no way back to sign in. They now hand
// the returned state to signalSessionExpired, the imperative half of the
// same signal the form hook raises.

const expired: FormState = { sessionExpired: true, message: SESSION_EXPIRED_MESSAGE };

describe("signalSessionExpired — the imperative session signal", () => {
  let dispatched: string[];

  beforeEach(() => {
    dispatched = [];
    vi.stubGlobal("window", {
      dispatchEvent: (e: Event) => {
        dispatched.push(e.type);
        return true;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fires the session-expired event on a session-expired result", () => {
    signalSessionExpired(expired);
    expect(dispatched).toEqual([SESSION_EXPIRED_EVENT]);
  });

  it("fires the session-restored event when a later action succeeds", () => {
    signalSessionExpired({ ok: true, message: "Saved." });
    expect(dispatched).toEqual([SESSION_RESTORED_EVENT]);
  });

  it("fires nothing for an ordinary failure or an empty state", () => {
    signalSessionExpired({ message: "A reason is required." });
    signalSessionExpired({});
    expect(dispatched).toEqual([]);
  });
});

describe("session-expired wiring — the useTransition consumers raise the banner too", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const quoteActions = read("src/components/docs/QuoteActions.tsx");
  const poActions = read("src/components/purchasing/PoActions.tsx");
  const inboxActions = read("src/components/approvals/InboxActions.tsx");
  const dialogs = read("src/components/docs/Dialogs.tsx");
  const quoteEditor = read("src/components/docs/QuoteEditor.tsx");

  it("QuoteActions signals from both run and runAndGo", () => {
    expect(quoteActions).toContain('from "@/components/useFormAction"');
    expect(quoteActions.match(/signalSessionExpired\(res\)/g)).toHaveLength(2);
  });

  it("PoActions signals from its run", () => {
    expect(poActions).toContain('from "@/components/useFormAction"');
    expect(poActions.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
  });

  it("the approval inbox's useRowAction signals from its run", () => {
    expect(inboxActions).toContain('from "@/components/useFormAction"');
    expect(inboxActions.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
  });

  it("QuoteEditor signals from both mark-as-sent transitions", () => {
    // The editor's save form goes through useFormAction, which signals
    // itself — but its two Mark-as-sent paths run in their own transitions
    // (markSentNow, and the "Yes, none" confirm falling back to the same
    // actions) and used to drop the returned state on the floor.
    expect(quoteEditor).toContain('from "@/components/useFormAction"');
    expect(quoteEditor).toContain("const res = await markSentAction(quoteId, confirmed);");
    expect(quoteEditor).toContain("const res = await fn(quoteId, approvalConfirmedRef.current);");
    expect(quoteEditor.match(/signalSessionExpired\(res\)/g)).toHaveLength(2);
  });

  it("VoidDialog — the void dialog every document page shares — signals on submit", () => {
    const start = dialogs.indexOf("export function VoidDialog");
    const body = dialogs.slice(start, dialogs.indexOf("export function", start + 1));
    expect(body).toContain("const res = await onVoid(reason);");
    expect(body).toContain("signalSessionExpired(res);");
    expect(dialogs).toContain('from "../useFormAction"');
  });
});
