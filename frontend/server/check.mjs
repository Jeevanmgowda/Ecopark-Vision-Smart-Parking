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
const another = browser();
const account = {
  name: "Second administrator",
  email: "operations@example.org",
  password,
  action: "joinAdmin",
};
assert.equal(
  (await another("action", { ...account, code: "wrong" })).code,
  400,
);
const invitation = await admin("security", {
  action: "invite",
  current: password,
  email: account.email,
});
assert.equal(
  (await another("action", { ...account, code: invitation.code })).code,
  200,
);
assert.equal((await another()).role, "admin");
assert.equal(
  (await browser()("action", { ...account, code: invitation.code })).code,
  400,
);
const key = await another("security", { action: "backup", current: password });
const reset = {
  action: "reset",
  email: account.email,
  password: password + "3",
  code: key.code,
};
assert.equal((await browser()("security", reset)).code, 200);
assert.equal((await browser()("security", reset)).code, 400);
assert.equal((await another()).role, "guest");
assert.equal(
  (
    await another("action", {
      action: "login",
      email: account.email,
      password: reset.password,
    })
  ).code,
  200,
);
const source = {
  id: "camera_demo_ufpr05_cloudy_2013-03-14",
  frame: 2,
  playing: false,
};
assert.equal((await browser()("source", source)).code, 403);
assert.equal((await admin("source", source)).code, 409);
assert.equal((await admin("action", { action: "reset" })).code, 200);
assert.equal((await admin("source", source)).code, 200);
assert.equal((await driver()).bays.length, 40);
assert.equal((await another("state", null, "true")).source.frame, 2);
assert.equal(
  (
    await admin("source", {
      id: "live",
      bays: [{ x: 0.1, y: 0.65, occupied: false }],
    })
  ).code,
  200,
);
assert.deepEqual((await driver()).free, ["L-1"]);
assert.equal((await admin("source", { id: "demo" })).code, 200);
assert.equal((await driver()).bays.length, 24);
console.log(
  "Admin invitation, one-time recovery, shared clip and camera selection passed.",
);
process.exit(0);
