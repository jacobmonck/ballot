import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import type { CodeSent, MyRegistration as Mine } from "../../shared/api";
import { formatEvent, formatZoned } from "../../shared/time";
import { PnmPhoto } from "../components/PnmPhoto";
import { CenteredMessage } from "../components/Status";
import { ApiFailure, change, get, messageOf, upload } from "./api";
import { CodeStep } from "./CodeStep";
import { ErrorText, Field, Narrow } from "./Field";
import { focusProblem, PersonFields } from "./PersonFields";
import { Turnstile } from "./Turnstile";
import { readWaitingCode, type WaitingCode, writeWaitingCode } from "./waitingCode";

// A PNM's own page: what they sent, and ways to change it.
export function MyRegistration() {
  const cycleId = useParams().cycleId!;
  const { data, error } = useQuery({ queryKey: ["mine", cycleId], queryFn: () => get<Mine>(`/api/pnm/${cycleId}`) });
  const [editing, setEditing] = useState(false);

  // A failed refresh in the background must not throw away what someone is typing.
  if (error && !data) {
    if (error instanceof ApiFailure && error.status === 401) return <ComeBack cycleId={cycleId} />;
    return <CenteredMessage title="Couldn't load this page">{messageOf(error)}</CenteredMessage>;
  }
  if (!data) return <CenteredMessage title="Loading" />;

  return editing ? (
    <Edit cycleId={cycleId} mine={data} onDone={() => setEditing(false)} />
  ) : (
    <Overview cycleId={cycleId} mine={data} onEdit={() => setEditing(true)} />
  );
}

function Overview({ cycleId, mine, onEdit }: { cycleId: string; mine: Mine; onEdit: () => void }) {
  const { chapter, cycle, pnm, answered } = mine;
  const client = useQueryClient();
  const existing = (useLocation().state as { existing?: boolean } | null)?.existing;
  const [error, setError] = useState<string | null>(null);
  const withdrawn = pnm.status === "withdrawn";
  const open = cycle.state === "open";

  const act = async (path: string, body: unknown) => {
    setError(null);
    try {
      await change("POST", `/api/pnm/${cycleId}/${path}`, body);
      await client.resetQueries({ queryKey: ["mine", cycleId] });
    } catch (failure) {
      setError(messageOf(failure));
    }
  };

  return (
    <Narrow>
      <p className="type-headline text-brass">
        {chapter.name}, {cycle.name}
      </p>
      <h1 className="type-display mt-1">{withdrawn ? "You've withdrawn" : "You're registered"}</h1>
      {existing && (
        <p role="status" className="mt-3 text-lg text-chalk">
          You had already registered with this email, so we kept what you sent then. You can change it below.
        </p>
      )}

      <section className="panel mt-7 p-5">
        <div className="flex items-center gap-4">
          <PnmPhoto name={pnm.name} url={pnm.photoUrl} className="size-20 shrink-0 rounded-2xl text-2xl" />
          <div className="min-w-0">
            <h2 className="type-title wrap-anywhere">{pnm.preferredName ?? pnm.name}</h2>
            <p className="wrap-anywhere text-chalk">{pnm.email}</p>
          </div>
        </div>
        <dl className="mt-5 space-y-4">
          {answered.map(({ id, label }) => (
            <div key={id}>
              <dt className="type-caption text-chalk">{label}</dt>
              <dd className="mt-0.5 wrap-anywhere whitespace-pre-wrap">{pnm.answers[id] ?? "Not answered"}</dd>
            </div>
          ))}
        </dl>
      </section>

      {!withdrawn && mine.events.length > 0 && (
        <section className="panel mt-5 p-5">
          <h2 className="type-headline">Events</h2>
          <ul className="mt-3 space-y-4">
            {mine.events.map(({ id, title, place, description, startsAt, checkedInAt }) => (
              <li key={id}>
                <p className="font-medium wrap-anywhere">
                  {title} {checkedInAt !== null && <span className="type-caption text-brass">You came</span>}
                </p>
                <p className="wrap-anywhere text-chalk">
                  {formatEvent(startsAt, chapter.timeZone)}, {place}
                </p>
                {description && <p className="mt-1 wrap-anywhere whitespace-pre-wrap text-chalk">{description}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-5 text-chalk">
        {open
          ? `You can make changes until ${formatZoned(cycle.deadlineAt, chapter.timeZone)}.`
          : `Registration has closed. For changes, email ${chapter.contactEmail}.`}
      </p>
      <ErrorText>{error}</ErrorText>

      <div className="mt-6 space-y-3">
        {open && !withdrawn && (
          <button type="button" className="btn btn-lg btn-primary w-full" onClick={onEdit}>
            Edit my answers
          </button>
        )}
        {withdrawn
          ? open && (
              <button
                type="button"
                className="btn btn-lg btn-primary w-full"
                onClick={() => void act("status", { withdrawn: false })}
              >
                Register again
              </button>
            )
          : null}
        <div className="flex justify-center gap-6 pt-2">
          {!withdrawn && (
            <button
              type="button"
              className="link"
              onClick={() => {
                if (confirm(`Withdraw from ${chapter.name} recruitment? The chapter will see that you did.`)) {
                  void act("status", { withdrawn: true });
                }
              }}
            >
              Withdraw
            </button>
          )}
          <button type="button" className="link" onClick={() => void act("sign-out", {})}>
            Sign out
          </button>
        </div>
      </div>
    </Narrow>
  );
}

function Edit({ cycleId, mine, onDone }: { cycleId: string; mine: Mine; onDone: () => void }) {
  // Held still while editing, so a refetch can't swap the questions.
  const [{ chapter, form, pnm }] = useState(mine);
  const client = useQueryClient();
  const [draft, setDraft] = useState({
    name: pnm.name,
    preferredName: pnm.preferredName ?? "",
    email: pnm.email,
    answers: pnm.answers,
  });
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setProblems({});
    setBusy(true);
    try {
      const { name, preferredName, answers } = draft;
      await upload("PUT", `/api/pnm/${cycleId}`, { name, preferredName, answers, formVersion: form.version }, photo);
      await client.invalidateQueries({ queryKey: ["mine", cycleId] });
      onDone();
      window.scrollTo(0, 0);
    } catch (failure) {
      setError(messageOf(failure));
      if (failure instanceof ApiFailure) {
        setProblems(failure.problems);
        focusProblem(failure.problems, form.questions);
      }
      setBusy(false);
    }
  };

  return (
    <Narrow>
      <h1 className="type-display">Edit my answers</h1>
      <p className="mt-2 text-chalk">
        Registered as {pnm.email}. To use another email, contact {chapter.contactEmail}.
      </p>
      <form className="mt-8" onSubmit={save}>
        <PersonFields
          draft={draft}
          onChange={setDraft}
          questions={form.questions}
          problems={problems}
          memberWord={chapter.memberWord}
          showEmail={false}
          currentPhoto={pnm.photoUrl}
          photo={photo}
          onPhoto={setPhoto}
        />
        <ErrorText>{error}</ErrorText>
        <div className="mt-8 flex gap-3">
          <button type="button" className="btn btn-lg btn-secondary" onClick={onDone}>
            Cancel
          </button>
          <button type="submit" className="btn btn-lg btn-primary flex-1" disabled={busy}>
            {busy ? "Saving" : "Save"}
          </button>
        </div>
      </form>
    </Narrow>
  );
}

// For another device, or after signing out.
export function ComeBack({
  cycleId,
  title = "Your registration",
  hint = "No email? This address may not be registered.",
  onVerified,
  onBack,
}: {
  cycleId: string;
  title?: string;
  hint?: string;
  onVerified?: () => Promise<void>;
  onBack?: () => void;
}) {
  const client = useQueryClient();
  const [email, setEmail] = useState("");
  const [human, setHuman] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [waiting, setWaiting] = useState(() => readWaitingCode(cycleId));
  const wait = (next: WaitingCode | null) => {
    writeWaitingCode(cycleId, next);
    setWaiting(next);
  };
  const [error, setError] = useState<string | null>(null);
  const { data: site } = useQuery({
    queryKey: ["site-key"],
    queryFn: () => get<{ turnstileSiteKey: string }>("/api/apply/site-key"),
    staleTime: Infinity,
  });

  const ask = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      const { codeId } = await change<CodeSent>("POST", `/api/pnm/${cycleId}/code`, { email, turnstile: human });
      wait({ email: email.trim(), codeId });
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setRound((current) => current + 1);
    }
  };

  if (waiting) {
    return (
      <Narrow>
        <CodeStep
          email={waiting.email}
          onBack={() => wait(null)}
          onResend={async () => {
            await change("POST", `/api/codes/${waiting.codeId}/resend`);
            wait(waiting);
          }}
          onVerify={async (code) => {
            await change("POST", `/api/codes/${waiting.codeId}/verify`, { code });
            writeWaitingCode(cycleId, null);
            await onVerified?.();
            await client.resetQueries({ queryKey: ["mine", cycleId] });
          }}
        />
        <p className="mt-8 text-center text-chalk">{hint}</p>
      </Narrow>
    );
  }

  return (
    <Narrow>
      <h1 className="type-display">{title}</h1>
      <p className="mt-3 text-lg text-chalk">Enter the email you registered with, and we'll send you a code.</p>
      <form className="mt-8 space-y-5" onSubmit={ask}>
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
        {site && <Turnstile siteKey={site.turnstileSiteKey} round={round} onToken={setHuman} />}
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="btn btn-lg btn-primary w-full" disabled={!human}>
          Send code
        </button>
        {onBack && (
          <button type="button" className="link mx-auto block" onClick={onBack}>
            Back
          </button>
        )}
      </form>
    </Narrow>
  );
}
