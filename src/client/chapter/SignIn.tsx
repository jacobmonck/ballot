import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import type { Me } from "../../shared/api";
import { CenteredMessage } from "../components/Status";
import { ApiFailure, change, get, messageOf } from "./api";
import { CodeStep } from "./CodeStep";
import { ErrorText, Field, Narrow } from "./Field";

export const useMe = () => useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/api/me") });

// Only a path on this site, so a crafted link can't send someone elsewhere after signing in.
function safePath(value: string | null): string {
  return value && /^\/[^/\\]/.test(value) ? value : "/c";
}

// Where to send someone who must sign in, or sign in again, before carrying on here.
export const signInPath = (again = false) =>
  `/sign-in?${again ? "again=1&" : ""}next=${encodeURIComponent(location.pathname + location.search)}`;

function EmailSignIn({ title, intro, onDone }: { title: string; intro: string; onDone: () => Promise<void> }) {
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = () => change("POST", "/api/auth/code", { email: email.trim() });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await send();
      setSent(true);
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Narrow>
        <CodeStep
          email={email.trim()}
          onBack={() => setSent(false)}
          onResend={async () => {
            await send();
          }}
          onVerify={async (otp) => {
            try {
              await change("POST", "/api/auth/sign-in/email-otp", { email: email.trim(), otp });
            } catch (failure) {
              if (!(failure instanceof ApiFailure) || failure.status === 0 || failure.status === 429) throw failure;
              throw new ApiFailure(failure.status, failure.code, "That code isn't right, or it has expired.");
            }
            await client.resetQueries();
            await onDone();
          }}
        />
        <p className="mt-8 text-center text-chalk">
          No email? Only people their chapter has invited can sign in, and each email gets a limited number of codes a
          day.
        </p>
      </Narrow>
    );
  }

  return (
    <Narrow>
      <h1 className="type-display">{title}</h1>
      <p className="mt-3 text-lg text-chalk">{intro}</p>
      <form className="mt-8 space-y-5" onSubmit={submit}>
        <Field name="email" label="Email">
          {(props) => (
            <input
              {...props}
              type="email"
              className="field"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
              required
            />
          )}
        </Field>
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="btn btn-lg btn-primary w-full" disabled={busy}>
          Send code
        </button>
      </form>
    </Narrow>
  );
}

export function SignIn() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data: me } = useMe();
  const again = params.has("again");
  const next = safePath(params.get("next"));
  // Signing in fills `me` just before the code step moves on, so only skip for someone who arrived signed in.
  const started = useRef(false);
  if (me && !again && !started.current) return <Navigate to={next} replace />;

  return (
    <EmailSignIn
      title={again ? "Confirm it's you" : "Sign in"}
      intro={again ? "This needs a sign-in from the last 15 minutes." : "We'll email you a code. There's no password."}
      onDone={async () => {
        started.current = true;
        navigate(next, { replace: true });
      }}
    />
  );
}

// Opened from an invitation link. The secret is in the fragment, so it never reaches a server log.
export function Invite() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const [token] = useState(() => location.hash.slice(1));
  const { data: me, isPending } = useMe();
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(false);

  const accept = async () => {
    tried.current = true;
    try {
      const { slug } = await change<{ slug: string }>("POST", "/api/invitations/accept", { token });
      await client.resetQueries();
      navigate(`/c/${slug}`, { replace: true });
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  // Someone already signed in needs no code.
  useEffect(() => {
    if (me && token && !tried.current) void accept();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [me, token]);

  if (!token) return <CenteredMessage title="This link is incomplete">Open it again from the message.</CenteredMessage>;
  if (error) {
    return (
      <CenteredMessage title="That didn't work">
        {error}
        {me && (
          <button
            type="button"
            className="link mx-auto mt-4 block"
            onClick={() => {
              void change("POST", "/api/auth/sign-out").then(() => location.reload());
            }}
          >
            Use a different email
          </button>
        )}
      </CenteredMessage>
    );
  }
  if (isPending || me) return <CenteredMessage title="Joining" />;

  return (
    <EmailSignIn
      title="You're invited"
      intro="Enter the email this invitation was sent to, and we'll send you a code."
      onDone={async () => {
        if (!tried.current) await accept();
      }}
    />
  );
}
