import { type FormEvent, useEffect, useState } from "react";
import { messageOf } from "./api";
import { ErrorText } from "./Field";

const RESEND_WAIT_S = 60;

// Asks for an emailed code, and offers a new one after a minute.
export function CodeStep({
  email,
  onVerify,
  onResend,
  onBack,
}: {
  email: string;
  onVerify: (code: string) => Promise<void>;
  onResend: () => Promise<void>;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [wait, setWait] = useState(RESEND_WAIT_S);

  useEffect(() => {
    if (wait === 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setSent(false);
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => onVerify(code));
  };

  return (
    <form onSubmit={submit}>
      <h1 className="type-display">Check your email</h1>
      <p className="mt-3 text-lg text-chalk">
        We sent a six-digit code to <span className="wrap-anywhere text-ivory">{email}</span>. It can take a minute, and
        may land in spam.
      </p>

      <label className="type-headline mt-8 block">
        Code
        <input
          className="field type-code mt-2 text-center text-3xl tracking-[0.3em]"
          value={code}
          onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          required
        />
      </label>
      <ErrorText>{error}</ErrorText>
      {sent && (
        <p role="status" className="mt-2 text-chalk">
          Sent. Use the newest email.
        </p>
      )}

      <button type="submit" className="btn btn-lg btn-primary mt-5 w-full" disabled={busy || code.length !== 6}>
        Continue
      </button>
      <div className="mt-5 flex justify-center gap-6">
        <button
          type="button"
          className="link disabled:no-underline"
          disabled={busy || wait > 0}
          onClick={() =>
            void run(async () => {
              await onResend();
              setCode("");
              setSent(true);
              setWait(RESEND_WAIT_S);
            })
          }
        >
          {wait > 0 ? `Send again in ${wait}s` : "Send again"}
        </button>
        <button type="button" className="link" onClick={onBack}>
          Wrong email?
        </button>
      </div>
    </form>
  );
}
