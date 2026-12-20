// Integration check for a fresh, isolated loopback PostgreSQL test database.
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import handler from "../api/parking.mjs";
const target = new URL(process.env.DATABASE_URL);
assert.equal(target.hostname, "127.0.0.1");
assert.match(target.pathname, /^\/eco_test_[a-z0-9]+$/);
const password = randomBytes(20).toString("hex"),
  salt = randomBytes(16).toString("hex");
process.env.ECOPARK_ADMIN_DIGEST =
  salt + "." + scryptSync(password, salt, 64).toString("hex");
function browser() {
  const cookies = {};
  return async (endpoint = "state", body, display = "false") => {
    let result;
    const res = {
      setHeader(k, v) {
        if (k === "Set-Cookie")
          cookies["__Host-ecopark"] = v.split(";")[0].split("=")[1];
      },
      status(code) {
        this.code = code;
        return this;
      },
      json(data) {
        result = data;
      },
    };
    await handler(
      {
        query: { endpoint, display },
        method: body ? "POST" : "GET",
        body,
        cookies,
        headers: { "x-eco": "1", "content-type": "application/json" },
      },
      res,
    );
    return { code: res.code, ...result };
  };
}
const a = browser(),
  b = browser(),
  admin = browser();
const initial = await a();
assert.equal(initial.code, 200);
assert.equal(initial.bays.length, 24);
const reserve = { action: "reserve", value: initial.free[0] };
const race = await Promise.all([a("action", reserve), b("action", reserve)]);
assert.deepEqual(race.map((x) => x.code).sort(), [200, 409]);
const driver = race[0].code === 200 ? a : b;
assert.equal(
  (
    await driver("action", {
      action: "register",
      email: "driver@example.org",
      name: "Driver",
      password,
    })
  ).code,
  200,
);
assert.equal((await driver()).booking.bay, reserve.value);
assert.equal((await driver("database")).code, 403);
assert.equal(
  (await admin("action", { action: "login", email: "admin", password })).code,
  200,
);
assert.equal((await admin("database")).bookings, 1);
const gate = await admin("state", null, "true");
assert.equal(
  (await driver("action", { action: "check", value: gate.code })).code,
  200,
);
assert.equal(
  (await driver("action", { action: "check", value: gate.code })).code,
  409,
);
const recovery = await admin("security", {
  action: "issue",
  current: password,
  email: "driver@example.org",
});
assert.equal(
  (
    await driver("security", {
      action: "reset",
      email: "driver@example.org",
      code: recovery.code,
      password: password + "2",
    })
  ).code,
  200,
);
assert.equal((await driver()).role, "guest");
assert.equal(
  (
    await admin("settings", {
      ...initial.config,
      name: "Neon Demo",
      minutes: 15,
    })
  ).code,
  200,
);
assert.equal((await driver()).config.name, "Neon Demo");
assert.equal((await admin("animation")).slots.length, 24);
console.log(
  "Shared state, booking race, check-in, login, recovery, access and settings passed.",
);
process.exit(0);
