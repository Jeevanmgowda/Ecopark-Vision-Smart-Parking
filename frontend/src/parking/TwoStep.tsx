import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { ShieldCheck } from "lucide-react";
import { CodeInput, SecretInput } from "../ui/Bits";
import { Button } from "../ui/Button";
import { toast } from "../ui/messages";
import { api } from "./api";

/** Turn sign-in codes from an authenticator app on or off for the signed-in account. */
export default function TwoStep({ on, admin }: { on: boolean; admin?: boolean }) {
  const [setup, show] = useState<{ secret: string; uri: string }>();
  const [err, fail] = useState("");
  const [busy, wait] = useState(false);

  async function send(e: React.FormEvent<HTMLFormElement>, action: string) {
    e.preventDefault();
    const form = e.currentTarget;
    fail("");
    wait(true);
    try {
      const r = await api("security", {
        action,
        ...Object.fromEntries(new FormData(form)),
      });
      form.reset();
      if (r.uri) return show(r);
      show(undefined);
      toast(r.message);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const error = err && (
    <p className="notice bad" role="alert">
      {err}
    </p>
  );
  if (setup)
    return (
      <form className="stack" key="confirm" onSubmit={(e) => send(e, "factorConfirm")}>
        <p>
          Scan this with an authenticator app, such as Google Authenticator or Microsoft
          Authenticator. Then enter the code it shows.
        </p>
        <QRCodeSVG
          className="qr"
          value={setup.uri}
          size={200}
          marginSize={4}
          bgColor="#ffffff"
          fgColor="#0a1a22"
          title="Setup QR code"
        />
        <p>
          No camera? Type this key into the app:{" "}
          <code className="token">{setup.secret.match(/.{4}/g)!.join(" ")}</code>
        </p>
        <CodeInput />
        {error}
        <div className="row wrap">
          <Button type="submit" busy={busy}>
            Turn on
          </Button>
          <Button variant="ghost" onClick={() => show(undefined)}>
            Cancel
          </Button>
        </div>
      </form>
    );
  return (
    <form
      className="stack"
      key={on ? "off" : "start"}
      onSubmit={(e) => send(e, on ? "factorOff" : "factorStart")}
    >
      <p>
        {on
          ? "On. Signing in needs your password and a code from your authenticator app."
          : "Off. Add a code from your phone, so a stolen password is not enough to sign in."}
      </p>
      {!on && admin && (
        <p className="notice">
          Generate a recovery key below first. It is the way back in if you lose your phone.
        </p>
      )}
      <label className="field">
        Confirm your password
        <SecretInput required name="current" autoComplete="current-password" />
      </label>
      {on && <CodeInput />}
      {error}
      <div>
        <Button type="submit" busy={busy} variant={on ? "danger" : "primary"}>
          <ShieldCheck /> {on ? "Turn off two-step sign-in" : "Set up two-step sign-in"}
        </Button>
      </div>
    </form>
  );
}
