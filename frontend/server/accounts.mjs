import {
  randomBytes,
  randomInt,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
const derive = promisify(scrypt);
export const random = () => randomBytes(24).toString("base64url");
export const pin = () => String(randomInt(1_000_000)).padStart(6, "0");
export const hash = (s) => createHash("sha256").update(s).digest("hex");
export function check(ok, message = "Not authorized.", status = 403) {
  if (!ok)
    throw Object.assign(new Error(message), { status, publicMessage: message });
}
export function field(s, max, min = 0) {
  check(
    typeof s === "string" &&
      s.length <= max &&
      s.trim().length >= min &&
      !s.includes("\0"),
    "Invalid field length or value.",
    400,
  );
  return s.trim();
}
async function digest(password, salt = random()) {
  return salt + "." + (await derive(password, salt, 64)).toString("hex");
}
async function verify(password, stored) {
  const candidate = await digest(password, stored?.split(".")[0]);
  check(
    stored &&
      stored.length === candidate.length &&
      timingSafeEqual(Buffer.from(stored), Buffer.from(candidate)),
    "Incorrect account or password.",
    401,
  );
}

export async function account(ctx) {
  const { q, input, op, session, role, owner, user, now, issue, lot } = ctx;
  const email = field(input.email ?? "", 120).toLowerCase();
  const password = input.password ?? "";
  field(password, 128);
  if (op === "invite" || op === "backup") {
    check(role === "admin");
    await verify(fieldPassword(input.current), user.digest);
    const code = random();
    if (op === "backup") {
      await q("UPDATE eco_web.accounts SET backup=$1 WHERE email=$2", [
        hash(code),
        owner,
      ]);
    } else {
      check(
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),
        "Enter a valid email.",
        400,
      );
      check(
        !(await q("SELECT 1 FROM eco_web.accounts WHERE email=$1", [email]))
          .length,
        "Choose an email without an existing account.",
        409,
      );
      await q("DELETE FROM eco_web.invitations WHERE expiry<=$1", [now]);
      await q(
        "INSERT INTO eco_web.invitations VALUES($1,$2,$3) ON CONFLICT(email) DO UPDATE SET token=excluded.token,expiry=excluded.expiry",
        [email, hash(code), now + 1800],
      );
    }
    return { code };
  }
  if (op === "logout") {
    await q("DELETE FROM eco_web.sessions WHERE id=$1", [session]);
    ctx.clear = true;
  } else if (op === "register" || op === "joinAdmin" || op === "login") {
    if (op === "register" || op === "joinAdmin") {
      const invited = op === "joinAdmin";
      if (invited) {
        field(password, 128, 10);
        const invite = await q(
          "DELETE FROM eco_web.invitations WHERE email=$1 AND token=$2 AND expiry>$3 RETURNING email",
          [email, hash(field(input.code, 128, 1)), now],
        );
        check(
          invite.length,
          "Invalid or expired administrator invitation.",
          400,
        );
      }
      check(
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),
        "Enter a valid email.",
        400,
      );
      field(password, 128, 8);
      const name = field(input.name, 64, 1);
      const rows = await q(
        "INSERT INTO eco_web.accounts(email,name,digest,role) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING email",
        [email, name, await digest(password), invited ? "admin" : "driver"],
      );
      check(rows.length, "Account already exists.", 409);
    } else {
      const [match] = await q(
        "SELECT digest FROM eco_web.accounts WHERE email=$1",
        [email],
      );
      await verify(password, match?.digest);
    }
    if (role === "guest" && owner) {
      check(
        !lot.passes.some((b) => b.owner === owner) ||
          !lot.passes.some((b) => b.owner === email),
        "Finish your guest pass before signing in.",
        409,
      );
      for (const b of lot.passes) if (b.owner === owner) b.owner = email;
      await q("UPDATE eco_web.history SET owner=$1 WHERE owner=$2", [
        email,
        owner,
      ]);
    }
    await q("DELETE FROM eco_web.sessions WHERE id=$1 OR expiry <= $2", [
      session,
      now,
    ]);
    await issue(email);
  } else if (op === "staff") {
    check(
      role === "admin" &&
        ["driver", "staff"].includes(input.value) &&
        email !== "admin",
    );
    const rows = await q(
      "UPDATE eco_web.accounts SET role=$1,recovery=NULL WHERE email=$2 AND role<>'admin' RETURNING email",
      [input.value, email],
    );
    check(rows.length, "Account not found.", 404);
    await q("DELETE FROM eco_web.sessions WHERE owner=$1", [email]);
  } else if (op === "profile") {
    check(user);
    await q(
      "UPDATE eco_web.accounts SET name=$1,vehicle=$2,preference=$3 WHERE email=$4",
      [
        field(input.name, 64, 1),
        field(input.vehicle ?? "", 32),
        field(input.preference ?? "Nearest", 40),
        owner,
      ],
    );
  } else if (op === "sessions") {
    check(user);
    await q("DELETE FROM eco_web.sessions WHERE owner=$1 AND id<>$2", [
      owner,
      session,
    ]);
    return { message: "Other devices signed out." };
  } else if (op === "issue") {
    check(role === "admin");
    await verify(fieldPassword(input.current), user.digest);
    const code = random();
    const rows = await q(
      "UPDATE eco_web.accounts SET recovery=$1,deadline=$2 WHERE email=$3 AND role<>'admin' RETURNING email",
      [hash(code), now + 600, email],
    );
    check(rows.length, "Choose a driver or staff account.", 400);
    return { code };
  } else if (op === "change" || op === "reset") {
    field(password, 128, 10);
    if (op === "reset") {
      const rows = await q(
        "UPDATE eco_web.accounts SET recovery=NULL,backup=NULL WHERE email=$1 AND ((role<>'admin' AND recovery=$2 AND deadline>$3) OR (role='admin' AND backup=$2)) RETURNING email",
        [email, hash(field(input.code, 128, 1)), now],
      );
      check(rows.length, "Invalid or expired code.", 400);
    } else {
      check(user);
      await verify(fieldPassword(input.current), user.digest);
      check(input.current !== password, "Choose a different password.", 400);
    }
    const target = op === "change" ? owner : email;
    await q(
      "UPDATE eco_web.accounts SET digest=$1,recovery=NULL,backup=NULL WHERE email=$2",
      [await digest(password), target],
    );
    await q("DELETE FROM eco_web.sessions WHERE owner=$1", [target]);
    if (op === "change") await issue(target);
    return {
      message:
        op === "change"
          ? "Password changed. Other devices signed out."
          : "Password reset. Sign in again.",
    };
  } else check(false, "Unknown action.", 400);
  return { ok: true };
}
function fieldPassword(s) {
  field(s, 128, 1);
  return s;
}
