import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Guard for Step 5 task 7.17 (finding 163): the login "Keep me signed in"
// checkbox had no shared-device caution anywhere in the form, so staff could
// leave a persistent session on a shared device without being told what that
// means. The form must carry the plain caution line with the checkbox.
// Source pin, same pattern as tests/auth-back-to-signin.test.ts — the login
// form is a client component using useActionState, so it is pinned at source
// and proven rendered by the task's before/after login-page captures.
const loginForm = readFileSync(join(process.cwd(), "src/app/login/LoginForm.tsx"), "utf8");

export const LOGIN_REMEMBER_CAUTION =
  "Only tick this on your own device — anyone using this device can then open the app as you.";

describe("login — keep me signed in caution (finding 163)", () => {
  it("shows the shared-device caution with the checkbox", () => {
    expect(loginForm).toContain(LOGIN_REMEMBER_CAUTION);
  });

  it("keeps the caution after the rememberMe checkbox and before the submit button", () => {
    const checkbox = loginForm.indexOf('name="rememberMe"');
    const caution = loginForm.indexOf(LOGIN_REMEMBER_CAUTION);
    const submit = loginForm.indexOf('type="submit"');
    expect(checkbox).toBeGreaterThan(-1);
    expect(caution).toBeGreaterThan(checkbox);
    expect(submit).toBeGreaterThan(caution);
  });

  it("does not change the checkbox itself", () => {
    expect(loginForm).toContain('<input type="checkbox" name="rememberMe" />');
    expect(loginForm).toContain("<span>Keep me signed in</span>");
  });
});
