import test from "node:test";
import assert from "node:assert/strict";
import { loginWithForm } from "../scripts/mobile-check.mjs";

function fakeLoginPage({ cookies = [{ name: "cka_session", value: "ondertekend", httpOnly: true }], submitUrl = "http://127.0.0.1:3000/?view=advice", loginError = "" } = {}) {
  const calls = { goto: [], fills: [], clicks: 0, navigationWaits: 0, cookieLookups: [] };
  let currentUrl = "";
  let pendingNavigation = null;
  const page = {
    calls,
    async goto(url, options) {
      calls.goto.push({ url, options });
      currentUrl = url;
      return { ok: () => true, status: () => 200 };
    },
    locator(selector) {
      if (selector === 'form[action="/login"]') {
        return {
          async count() { return 1; },
          locator(innerSelector) {
            assert.equal(innerSelector, 'button[type="submit"]');
            return {
              async click() {
                calls.clicks += 1;
                currentUrl = submitUrl;
                if (pendingNavigation) pendingNavigation();
              }
            };
          }
        };
      }
      if (selector === ".login-error") {
        return { async textContent() { return loginError; } };
      }
      throw new Error(`Onverwachte selector: ${selector}`);
    },
    async fill(selector, value) {
      calls.fills.push([selector, value]);
    },
    waitForNavigation(options) {
      calls.navigationWaits += 1;
      assert.equal(options.waitUntil, "domcontentloaded");
      return new Promise((resolve) => { pendingNavigation = resolve; });
    },
    url() {
      return currentUrl;
    },
    context() {
      return {
        async cookies(baseUrl) {
          calls.cookieLookups.push(baseUrl);
          return cookies;
        }
      };
    }
  };
  return page;
}

const options = { baseUrl: "http://127.0.0.1:3000/", user: "Nick", password: "geheim", timeout: 1234 };

test("mobile-check logt in via het formulier op /login en accepteert daarna de HttpOnly cka_session-cookie", async () => {
  const page = fakeLoginPage();
  await loginWithForm(page, options);
  assert.equal(page.calls.goto.length, 1);
  assert.equal(page.calls.goto[0].url, "http://127.0.0.1:3000/login?next=%2F%3Fview%3Dadvice");
  assert.equal(page.calls.goto[0].options.timeout, 1234);
  assert.deepEqual(page.calls.fills, [["#username", "Nick"], ["#password", "geheim"]]);
  assert.equal(page.calls.clicks, 1);
  assert.equal(page.calls.navigationWaits, 1);
  assert.deepEqual(page.calls.cookieLookups, ["http://127.0.0.1:3000"]);
});

test("mobile-check weigert een ontbrekende, lege of niet-HttpOnly cka_session-cookie", async () => {
  const cases = [
    [],
    [{ name: "cka_session", value: "", httpOnly: true }],
    [{ name: "cka_session", value: "ondertekend", httpOnly: false }],
    [{ name: "andere_cookie", value: "x", httpOnly: true }]
  ];
  for (const cookies of cases) {
    const page = fakeLoginPage({ cookies });
    await assert.rejects(
      loginWithForm(page, options),
      /Inloggen via \/login zette geen HttpOnly sessiecookie cka_session\./,
      JSON.stringify(cookies)
    );
  }
});

test("mobile-check stopt met een duidelijke fout als /login op het formulier blijft", async () => {
  const page = fakeLoginPage({
    submitUrl: "http://127.0.0.1:3000/login?next=%2F%3Fview%3Dadvice",
    loginError: "Onjuiste gebruikersnaam of wachtwoord."
  });
  await assert.rejects(
    loginWithForm(page, options),
    /Inloggen via \/login mislukt: Onjuiste gebruikersnaam of wachtwoord\./
  );
  assert.equal(page.calls.cookieLookups.length, 0);
});
