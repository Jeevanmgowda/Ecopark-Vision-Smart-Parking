import { observe } from "./sources.mjs";
import { advance } from "./traffic.generated.mjs";
import { check, field, random, pin } from "./accounts.mjs";
export function initial() {
  return {
    config: {
      name: "EcoPark Vision",
      demoMinutes: 2,
      rotation: 45,
      guests: true,
      accepting: true,
      lowSpaces: 3,
      staleSeconds: 4,
      noShow: 5,
    },
    minutes: 15,
    passes: [],
    events: [],
    next: 1,
    last: 0,
    until: 0,
  };
}
export function configure({ lot, input, role }) {
  check(role === "admin");
  const ranges = {
    minutes: [1, 120],
    demoMinutes: [1, 30],
    rotation: [15, 180],
    lowSpaces: [0, 300],
    staleSeconds: [2, 30],
    noShow: [1, 60],
  };
  for (const [k, [min, max]] of Object.entries(ranges)) {
    const value = Number(input[k]);
    check(
      Number.isInteger(value) && value >= min && value <= max,
      "Check timer and capacity limits.",
      400,
    );
    if (k === "minutes") lot.minutes = value;
    else lot.config[k] = value;
  }
  lot.config.name = field(input.name, 60, 1);
  for (const k of ["guests", "accepting"]) {
    check(typeof input[k] === "boolean", "Invalid settings.", 400);
    lot.config[k] = input[k];
  }
  lot.until = 0;
  return { saved: true };
}
export function tick({ lot, now, op, input, role }, command = false) {
  if (command) {
    check(role === "admin");
    check(
      [
        "reset",
        "bay",
        "arrive",
        "leave",
        "pedestrian",
        "rush",
        "weather",
        "speed",
        "legacy",
        "autoTraffic",
        "paused",
        "showYoloOverlay",
        "showGuidancePath",
      ].includes(op),
      "Unknown control.",
      400,
    );
    if (op === "reset") {
      lot.passes = [];
      lot.events = [];
      lot.until = 0;
      lot.sample = 0;
    }
  }
  if (now >= lot.until) {
    lot.code = pin();
    lot.until = now + lot.config.rotation;
  }
  if (lot.source) return;
  if (command || now - lot.last >= 0.25) {
    lot.sim = advance(
      lot.sim,
      {
        action: command ? op : "",
        value: op === "speed" ? Number(input.value) : input.value,
        holds: lot.passes.map((b) => b.bay),
      },
      lot.last ? now - lot.last : 0.1,
    );
    lot.last = now;
    lot.sim.history = [];
    lot.sim.events = [];
  }
}
function note(lot, now, b) {
  lot.events.unshift({
    ts: now,
    note: "Pass #" + b.id + " · " + (b.bay || "Queue") + " · " + b.state,
  });
  lot.events.length = Math.min(40, lot.events.length);
}
export async function sync({ lot, now, q }) {
  const feed = lot.source ? observe(lot, now) : null;
  const bays =
    feed?.bays ??
    lot.sim.slots
      .map((s) => ({
        id: s.id,
        state:
          s.state === "occupied"
            ? "occupied"
            : s.state === "verifying" ||
                s.occupyingVehicleId ||
                (s.reservedByVehicleId && s.reservedByVehicleId !== "hold")
              ? "moving"
              : "free",
        distance: s.distanceMeters,
        x: s.cx / 960,
        y: s.cy / 580,
        aisle: s.aisleY / 580,
      }))
      .sort((a, b) => a.distance - b.distance);
  for (const b of lot.passes) {
    const seen = bays.find((x) => x.id === b.bay)?.state;
    const old = b.state;
    if (old === "cancelled") continue;
    if (!b.checked && now >= b.expires) b.state = "expired";
    else if (seen === "occupied") {
      if (old === "checked") b.state = "parked";
      if (old === "held") b.state = "conflict";
      if (old === "offer") {
        b.state = "waiting";
        b.bay = null;
      }
    } else if (seen === "free") {
      if (old === "parked") b.state = "completed";
      if (old === "conflict") b.state = "held";
    }
    if (b.state !== old) note(lot, now, b);
  }
  const done = ["completed", "expired", "cancelled"];
  for (const b of lot.passes.filter((b) => done.includes(b.state))) {
    await q(
      "INSERT INTO eco_web.history(id,owner,bay,state,created) VALUES($1,$2,$3,$4,$5)",
      [b.id, b.owner, b.bay, b.state, b.created],
    );
  }
  lot.passes = lot.passes.filter((b) => !done.includes(b.state));
  const used = bays.filter((s) => s.state === "occupied").length;
  const free = bays
    .filter(
      (s) => s.state === "free" && !lot.passes.some((b) => b.bay === s.id),
    )
    .map((s) => s.id);
  for (const b of lot.passes) {
    if (b.state === "waiting" && free.length) {
      b.state = "offer";
      b.bay = free.shift();
      note(lot, now, b);
    }
    const slot = bays.find((s) => s.id === b.bay);
    if (slot && slot.state !== "occupied") slot.state = "held";
  }
  if (feed?.fresh !== false && (!lot.sample || now - lot.sample >= 10)) {
    await q("INSERT INTO eco_web.samples VALUES($1,$2,$3,$4)", [
      now,
      used,
      bays.length,
      free.length,
    ]);
    lot.sample = now;
  }
  return {
    lot: "demo",
    bays,
    free,
    used,
    now,
    config: lot.config,
    fresh: feed?.fresh ?? true,
    source: feed?.source,
  };
}
export async function booking(ctx, free) {
  const { lot, op, input, now, role, issue } = ctx;
  let owner = ctx.owner;
  const value = field(input.value ?? "", 512);
  let b = lot.passes.find((x) => x.owner === owner);
  if (op === "reserve") {
    check(lot.config.accepting, "Reservations paused.", 409);
    check(role !== "guest" || lot.config.guests, "Please sign in.");
    check(
      !b && free.includes(value),
      "Space unavailable or you already have a pass.",
      409,
    );
    if (!owner) {
      owner = "guest-" + random();
      await issue(owner);
    }
    b = {
      owner,
      id: lot.next++,
      bay: value,
      state: "held",
      created: now,
      expires: now + 60 * lot.config.demoMinutes,
      checked: null,
      pass: random(),
    };
    lot.passes.push(b);
  } else {
    if (op === "redeem" || op === "release") {
      check(role === "admin" || role === "staff");
      b = lot.passes.find((x) =>
        op === "redeem" ? x.pass === value : String(x.id) === value,
      );
    }
    check(b, "Active pass not found.", 409);
    if (op === "check" || op === "redeem") {
      check(
        ["held", "conflict"].includes(b.state) && b.expires > now,
        "Pass already used or unavailable.",
        409,
      );
      check(
        op === "redeem" || (value === lot.code && now < lot.until),
        "Invalid gate code.",
        400,
      );
      b.checked = now;
      b.state = "checked";
    } else if (
      (op === "cancel" && !b.checked) ||
      (op === "release" && ["checked", "parked"].includes(b.state))
    )
      b.state = "cancelled";
    else if (op === "replace" && b.state === "conflict") {
      b.bay = null;
      b.state = "waiting";
    } else if (op === "accept" && b.state === "offer" && b.bay === value)
      b.state = "held";
    else check(false, "Pass changed. Refresh and retry.", 409);
  }
  note(lot, now, b);
  return { ok: true };
}
