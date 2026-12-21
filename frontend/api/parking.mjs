import pg from "pg";
import { selectSource } from "../server/sources.mjs";
import { account, random, hash, check, field } from "../server/accounts.mjs";
import { initial, tick, sync, booking, configure } from "../server/lot.mjs";
import models from "../server/metrics.json" with { type: "json" };

let pool, ready;
const cookie = "__Host-ecopark";
async function initialize(db) {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(482939124)");
    await db.query(`
      CREATE SCHEMA IF NOT EXISTS eco_web;
      REVOKE ALL ON SCHEMA eco_web FROM PUBLIC;
      CREATE TABLE IF NOT EXISTS eco_web.accounts(
        email text PRIMARY KEY, name text NOT NULL,digest text NOT NULL, role text NOT NULL DEFAULT 'driver',
        preference text DEFAULT 'Nearest',vehicle text DEFAULT '', recovery text,deadline float8);
      CREATE TABLE IF NOT EXISTS eco_web.invitations(email text PRIMARY KEY, token text NOT NULL, expiry float8 NOT NULL);
      ALTER TABLE eco_web.accounts ADD COLUMN IF NOT EXISTS backup text;
      CREATE TABLE IF NOT EXISTS eco_web.sessions(id text PRIMARY KEY,owner text NOT NULL,expiry float8 NOT NULL);
      CREATE INDEX IF NOT EXISTS eco_sessions_owner ON eco_web.sessions(owner);
      CREATE TABLE IF NOT EXISTS eco_web.lot(id integer PRIMARY KEY,data jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS eco_web.history(id integer PRIMARY KEY,owner text,bay text,state text,created float8);
      CREATE INDEX IF NOT EXISTS eco_history_owner ON eco_web.history(owner,id);
      CREATE TABLE IF NOT EXISTS eco_web.samples(ts float8 PRIMARY KEY,used integer,capacity integer,free integer);
      CREATE TABLE IF NOT EXISTS eco_web.limits(id text PRIMARY KEY,window_start integer,attempts integer);`);
    await db.query(
      "INSERT INTO eco_web.lot VALUES(1,$1) ON CONFLICT DO NOTHING",
      [initial()],
    );
    const admin = process.env.ECOPARK_ADMIN_DIGEST;
    if (/^[a-f0-9]{32}\.[a-f0-9]{128}$/.test(admin || "")) {
      await db.query(
        "INSERT INTO eco_web.accounts(email,name,digest,role) VALUES('admin','Lot manager',$1,'admin') ON CONFLICT DO NOTHING",
        [admin],
      );
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  }
}
async function run(ctx, display) {
  const { q, role, owner, lot, op, endpoint, now, user } = ctx;
  const staff = role === "admin" || role === "staff";
  if (
    endpoint === "security" ||
    (endpoint === "action" &&
      ["login", "logout", "register", "joinAdmin", "staff", "profile"].includes(
        op,
      ))
  )
    return account(ctx);
  if (endpoint === "source") {
    check(role === "admin");
    selectSource(ctx);
    return { ok: true };
  }
  if (endpoint === "settings") return configure(ctx);
  if (endpoint === "database") {
    check(role === "admin");
    const [counts] = await q(
      "SELECT (SELECT count(*)::int FROM eco_web.accounts) accounts, (SELECT count(*)::int FROM eco_web.history) bookings, (SELECT count(*)::int FROM eco_web.samples) samples",
    );
    return {
      ...counts,
      bookings: counts.bookings + lot.passes.length,
      integrity: "ok",
      checked: now,
      engine: "Neon PostgreSQL",
    };
  }
  if (endpoint === "export") {
    check(role === "admin");
    const rows = await q("SELECT * FROM eco_web.samples ORDER BY ts");
    return [
      "unix_seconds,occupied,capacity,available",
      ...rows.map((r) => [r.ts, r.used, r.capacity, r.free].join(",")),
    ].join("\n");
  }
  const passAction = [
    "reserve",
    "check",
    "redeem",
    "cancel",
    "replace",
    "accept",
    "release",
  ].includes(op);
  const command = endpoint === "action" && !passAction;
  if (endpoint === "animation") check(role === "admin" && !lot.source);
  if (command)
    check(!lot.source, "Switch back to the simulator from Camera first.", 409);
  tick(ctx, command);
  if (command && op === "reset")
    await q("DELETE FROM eco_web.history; DELETE FROM eco_web.samples");
  const data = await sync(ctx);
  if (endpoint === "action") {
    if (passAction) {
      check(
        data.fresh || op === "cancel" || op === "release",
        "Camera unavailable.",
        409,
      );
      await booking(ctx, data.free);
      await sync(ctx);
    }
    return { ok: true };
  }
  if (endpoint === "animation") return lot.sim;
  if (display)
    return staff ? { ...data, code: lot.code, until: lot.until } : data;
  const mine = lot.passes.find((b) => b.owner === owner);
  const history = owner
    ? await q(
        "SELECT id,bay,state,created FROM eco_web.history WHERE owner=$1 ORDER BY id DESC LIMIT 12",
        [owner],
      )
    : [];
  if (mine)
    history.unshift({
      id: mine.id,
      state: mine.state,
      bay: mine.bay,
      created: mine.created,
    });
  Object.assign(data, {
    role,
    postgres: true,
    profile: user
      ? {
          name: user.name,
          email: user.email,
          vehicle: user.vehicle,
          preference: user.preference,
          role,
        }
      : null,
    booking: mine ?? null,
    history,
    minutes: lot.config.demoMinutes,
    defaultMinutes: lot.minutes,
    forecast: Array(3).fill(data.free.length),
  });
  if (staff)
    Object.assign(data, {
      events: lot.events,
      active: lot.passes.map(({ id, bay, state, expires, checked }) => ({
        id,
        bay,
        state,
        expires,
        checked,
      })),
      stats: (
        await q("SELECT * FROM eco_web.samples ORDER BY ts DESC LIMIT 180")
      ).reverse(),
    });
  if (role === "admin")
    Object.assign(data, {
      staff: await q(
        "SELECT name,email,role FROM eco_web.accounts WHERE role<>'admin' ORDER BY email",
      ),
      models,
      camera: "demo",
      videos: [],
    });
  return data;
}
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  let db,
    tx = false;
  try {
    const endpoint = req.query.endpoint;
    const post = ["action", "settings", "security", "source"].includes(
      endpoint,
    );
    check(
      post || ["state", "animation", "export", "database"].includes(endpoint),
      "Use the desktop service for camera operations.",
      404,
    );
    check(req.method === (post ? "POST" : "GET"), "Method not allowed.", 405);
    if (post) {
      check(
        req.headers["x-eco"] === "1" &&
          req.headers["content-type"]?.startsWith("application/json"),
      );
      check(
        !req.headers.origin ||
          req.headers.origin === "https://" + req.headers.host,
      );
      check(
        Number(req.headers["content-length"] || 0) <= 8192,
        "Request too large.",
        413,
      );
    }
    const input = post ? req.body : {};
    check(
      input && typeof input === "object" && !Array.isArray(input),
      "Invalid request.",
      400,
    );
    const op = field(input.action ?? "", 40);
    const session = hash(req.cookies?.[cookie] ?? "");
    const url = process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED;
    if (!url) throw Error("Missing database");
    if (!pool) {
      pool = new pg.Pool({
        connectionString: url,
        max: 3,
        connectionTimeoutMillis: 8000,
        idleTimeoutMillis: 10000,
      });
      pool.on("error", () => {});
    }
    db = await pool.connect();
    if (!ready)
      ready = initialize(db).catch((e) => {
        ready = null;
        throw e;
      });
    await ready;
    const q = async (sql, args) => (await db.query(sql, args)).rows;
    const now = Date.now() / 1000;
    if (post) {
      const windowStart = Math.floor(now / 60);
      const ip =
        req.headers["x-vercel-forwarded-for"] ||
        req.headers["x-forwarded-for"] ||
        req.socket?.remoteAddress ||
        "unknown";
      const key = hash(ip + ":" + endpoint);
      const [r] = await q(
        `INSERT INTO eco_web.limits VALUES($1,$2,1) ON CONFLICT(id) DO UPDATE SET
        attempts=CASE WHEN limits.window_start=$2 THEN limits.attempts+1 ELSE 1 END,window_start=$2 RETURNING attempts`,
        [key, windowStart],
      );
      check(
        r.attempts <=
          (endpoint === "action" || endpoint === "source" ? 45 : 15),
        "Try again in one minute.",
        429,
      );
      if (r.attempts === 1)
        await q("DELETE FROM eco_web.limits WHERE window_start<$1", [
          windowStart - 2,
        ]);
    }
    await q("BEGIN");
    tx = true;
    const [{ data: lot }] = await q(
      "SELECT data FROM eco_web.lot WHERE id=1 FOR UPDATE",
    );
    const [match] = req.cookies?.[cookie]
      ? await q(
          "SELECT s.owner,a.* FROM eco_web.sessions s LEFT JOIN eco_web.accounts a ON a.email=s.owner WHERE s.id=$1 AND s.expiry>$2",
          [session, now],
        )
      : [];
    let token;
    const ctx = {
      q,
      lot,
      input,
      op,
      endpoint,
      session,
      now: Date.now() / 1000,
      owner: match?.owner,
      role: match?.role || "guest",
      user: match?.email ? match : null,
      async issue(owner) {
        token = random();
        await q("INSERT INTO eco_web.sessions VALUES ($1,$2,$3)", [
          hash(token),
          owner,
          now + 604800,
        ]);
      },
    };
    const last = lot.last;
    const lastSample = lot.sample;
    const oldPasses = JSON.stringify(lot.passes);
    const data = await run(ctx, req.query.display === "true");
    if (
      post ||
      lastSample !== lot.sample ||
      last !== lot.last ||
      oldPasses !== JSON.stringify(lot.passes) ||
      lot.until === ctx.now + lot.config.rotation
    )
      await q("UPDATE eco_web.lot SET data=$1 WHERE id=1", [lot]);
    await q("COMMIT");
    tx = false;
    if (token || ctx.clear)
      res.setHeader(
        "Set-Cookie",
        cookie +
          "=" +
          (token || "") +
          "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" +
          (token ? 604800 : 0),
      );
    if (endpoint === "export") {
      res.setHeader("Content-Type", "text/csv");
      res.setHeader(
        "Content-Disposition",
        "attachment; filename=occupancy.csv",
      );
      return res.end(data);
    }
    res.status(200).json(data);
  } catch (err) {
    if (tx) await db.query("ROLLBACK").catch(() => {});
    if (!err.publicMessage)
      console.error("EcoPark storage", err.code || err.name);
    res.status(err.publicMessage ? err.status : 503).json({
      detail: err.publicMessage || "Parking service unavailable. Please retry.",
    });
  } finally {
    db?.release();
  }
}
