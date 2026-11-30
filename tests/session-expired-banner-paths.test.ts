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

describe("session-expired wiring — full-app census (R3 Fix I): every remaining consumer signals", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const sliceFn = (file: string, startMarker: string) => {
    const start = file.indexOf(startMarker);
    expect(start).toBeGreaterThanOrEqual(0);
    const next = file.indexOf("export function", start + 1);
    return next === -1 ? file.slice(start) : file.slice(start, next);
  };

  it("Dialogs.tsx: DeleteDialog, ConvertDialog and AddAddressDialog signal on submit", () => {
    const dialogs = read("src/components/docs/Dialogs.tsx");
    const del = sliceFn(dialogs, "export function DeleteDialog");
    expect(del).toContain("const res = await onDelete(reason);");
    expect(del).toContain("signalSessionExpired(res);");
    const conv = sliceFn(dialogs, "export function ConvertDialog");
    expect(conv).toContain("const res = await onConvert({");
    expect(conv).toContain("signalSessionExpired(res);");
    const addAddr = sliceFn(dialogs, "export function AddAddressDialog");
    expect(addAddr).toContain("const res = await action(fields);");
    expect(addAddr).toContain("signalSessionExpired(res);");
    // VoidDialog (1) + the three above = 4 signal calls in the file.
    expect(dialogs.match(/signalSessionExpired\(res\)/g)).toHaveLength(4);
  });

  it("DocButtons CloseDialog signals on confirm", () => {
    const docButtons = read("src/components/purchasing/DocButtons.tsx");
    const close = sliceFn(docButtons, "export function CloseDialog");
    expect(close).toContain("const res = await onConfirm(reason);");
    expect(close).toContain("signalSessionExpired(res);");
    expect(docButtons).toContain('from "@/components/useFormAction"');
  });

  it("AddressCards and BusinessDocuments signal from their shared run() helpers", () => {
    for (const rel of ["src/components/AddressCards.tsx", "src/components/BusinessDocuments.tsx"]) {
      const file = read(rel);
      expect(file).toContain('from "./useFormAction"');
      expect(file).toContain("const res = await fn();");
      expect(file.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
    }
  });

  it("AddCustomerDialog and AddSupplierDialog signal on submit", () => {
    const customer = read("src/components/docs/AddCustomerDialog.tsx");
    expect(customer).toContain('from "@/components/useFormAction"');
    expect(customer).toContain("const res = await createCustomerForQuoteAction({}, fd);");
    expect(customer.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
    const supplier = read("src/components/purchasing/AddSupplierDialog.tsx");
    expect(supplier).toContain('from "@/components/useFormAction"');
    expect(supplier).toContain("const res = await createInlineSupplierAction({}, fd);");
    expect(supplier.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
  });

  it("AttachmentArchiveButton signals on remove", () => {
    const btn = read("src/components/AttachmentArchiveButton.tsx");
    expect(btn).toContain('from "@/components/useFormAction"');
    expect(btn).toContain("const res = await action();");
    expect(btn.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
  });

  it("store-order consumers signal: ConvertStoreOrderDialog once, StoreOrderMirrorActions twice", () => {
    const convert = read("src/components/store-orders/ConvertStoreOrderDialog.tsx");
    expect(convert).toContain('from "@/components/useFormAction"');
    expect(convert).toContain("const res = await convertStoreOrderAction(prep.orderId, input);");
    expect(convert.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
    const mirror = read("src/components/store-orders/StoreOrderMirrorActions.tsx");
    expect(mirror).toContain('from "@/components/useFormAction"');
    expect(mirror).toContain("const res = await markStoreOrderProvisioningAction(orderId);");
    expect(mirror).toContain("const res = await refundStoreOrderAction(orderId, { kind, reason: reason.trim() });");
    expect(mirror.match(/signalSessionExpired\(res\)/g)).toHaveLength(2);
  });

  it("settings consumers using bare useActionState signal through the hook half", () => {
    const apiKeys = read("src/app/(app)/settings/ApiKeysTab.tsx");
    expect(apiKeys).toContain('from "@/components/useFormAction"');
    expect(apiKeys).toContain("useSessionExpiredSignal(state);");
    expect(apiKeys).toContain("const res = await revokeApiKeyAction(id);");
    expect(apiKeys.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
    const access = read("src/app/(app)/settings/AccessReviewCard.tsx");
    expect(access).toContain('from "@/components/useFormAction"');
    expect(access).toContain("useSessionExpiredSignal(state);");
  });

  it("both two-factor forms signal through the hook half", () => {
    const twoFactor = read("src/app/(app)/account/two-step/TwoFactorForms.tsx");
    expect(twoFactor).toContain('from "@/components/useFormAction"');
    expect(twoFactor.match(/useSessionExpiredSignal\(state\);/g)).toHaveLength(2);
  });
});
describe("session-expired wiring — the contacts consumers raise the banner too", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
  const contactCards = read("src/components/ContactCards.tsx");
  const addContactDialog = read("src/components/docs/AddContactDialog.tsx");

  // Errands R2 verdict, item 5: the #391 census missed the contacts cards.
  // handleMakeMain / handleSetActive awaited the action and threw the
  // returned FormState away, so an expired session was a silent no-op —
  // the menu item simply did nothing. They now hold the state and hand it
  // to signalSessionExpired like every other useTransition consumer.
  it("ContactCards signals from both row actions", () => {
    expect(contactCards).toContain('from "@/components/useFormAction"');
    expect(contactCards).toContain("const res = await makeMainAction(id);");
    expect(contactCards).toContain("const res = await setContactActiveAction(id, active);");
    expect(contactCards.match(/signalSessionExpired\(res\)/g)).toHaveLength(2);
  });

  // The add-contact drawer held its result in local state and showed the
  // message inline, but never raised the banner — same defect class, so it
  // signals from its submit transition too.
  it("AddContactDialog signals from its submit", () => {
    expect(addContactDialog).toContain('from "@/components/useFormAction"');
    expect(addContactDialog).toContain("const res = await createInlineContactAction(owner, {}, fd);");
    expect(addContactDialog.match(/signalSessionExpired\(res\)/g)).toHaveLength(1);
  });
});
