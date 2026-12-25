// Run with: node --test supabase/functions/notify-alert/verify.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { sign, verify } from "./verify.ts";

test("accepts a request once, and refuses changes, age and a missing secret", async () => {
  const now = 1_800_000_000, at = String(now), body = '{"kind":"full"}';
  const mac = await sign("secret", at, body);
  assert.equal(await verify("secret", at, mac, body + " ", now), false);
  assert.equal(await verify("other", at, mac, body, now), false);
  assert.equal(await verify("", at, await sign("x", at, body), body, now), false);
  assert.equal(await verify("secret", at, mac, body, now + 301), false);
  assert.equal(await verify("secret", at, mac, body, now), true);
  assert.equal(await verify("secret", at, mac, body, now), false);
});
