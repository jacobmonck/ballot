import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import type { CodeSent, PublicForm, Verified } from "../../shared/api";
import { formatZoned } from "../../shared/time";
import { CenteredMessage } from "../components/Status";
import { ApiFailure, change, get, messageOf, upload } from "./api";
import { CodeStep } from "./CodeStep";
import { ErrorText, Narrow } from "./Field";
import { emptyDraft, focusProblem, type PersonDraft, PersonFields } from "./PersonFields";
import { Turnstile } from "./Turnstile";

// Kept in this tab only, so a dropped connection or a reload doesn't lose the answers.
function readDraft(key: string): PersonDraft {
  try {
    return { ...emptyDraft, ...(JSON.parse(sessionStorage.getItem(key) ?? "{}") as Partial<PersonDraft>) };
  } catch {
    return emptyDraft;
  }
}

function writeDraft(key: string, draft: PersonDraft | null) {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    // Private windows may refuse storage. The form still works until the tab reloads.
  }
}

// The public registration page.
export function Apply() {
  const token = useParams().token!;
  // The form must not change under someone typing, so it loads once.
  const { data, error } = useQuery({
    queryKey: ["apply", token],
    queryFn: () => get<PublicForm>(`/api/apply/${encodeURIComponent(token)}`),
    staleTime: Infinity,
  });

  if (error) {
    const missing = error instanceof ApiFailure && error.status === 404;
    return (
      <CenteredMessage title={missing ? "This link doesn't work" : "Couldn't load the form"}>
        {missing ? "Check it with the chapter that shared it." : messageOf(error)}
      </CenteredMessage>
    );
  }
  if (!data) return <CenteredMessage title="Loading" />;

  const { chapter, cycle } = data;
  if (cycle.state !== "open") {
    return (
      <CenteredMessage title={cycle.state === "upcoming" ? "Not open yet" : "Registration is closed"}>
        {cycle.state === "upcoming"
          ? `${chapter.name} opens registration ${formatZoned(cycle.opensAt, chapter.timeZone)}.`
          : `It closed ${formatZoned(cycle.deadlineAt, chapter.timeZone)}.`}{" "}
        Questions? Email {chapter.contactEmail}.
        <a className="link mt-4 block" href={`/me/${cycle.id}`}>
          Already registered?
        </a>
      </CenteredMessage>
    );
  }
  return <Form token={token} data={data} />;
}

function Form({ token, data: { chapter, cycle, form, turnstileSiteKey } }: { token: string; data: PublicForm }) {
  const navigate = useNavigate();
  const draftKey = `registration:${cycle.id}`;
  const [draft, setDraft] = useState(() => readDraft(draftKey));
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [human, setHuman] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const [codeId, setCodeId] = useState<string | null>(null);

  useEffect(() => writeDraft(draftKey, draft), [draftKey, draft]);
  useEffect(() => {
    document.title = `${chapter.name} ${cycle.name}`;
  }, [chapter.name, cycle.name]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!photo) {
      const missing = { photo: "Add a photo of yourself." };
      setProblems(missing);
      focusProblem(missing, form.questions);
      return;
    }

    setProblems({});
    setBusy(true);
    try {
      const body = { ...draft, formVersion: form.version, turnstile: human };
      const sent = await upload<CodeSent>("POST", `/api/apply/${encodeURIComponent(token)}`, body, photo);
      setCodeId(sent.codeId);
      window.scrollTo(0, 0);
    } catch (failure) {
      setError(messageOf(failure));
      if (failure instanceof ApiFailure) {
        setProblems(failure.problems);
        focusProblem(failure.problems, form.questions);
      }
    } finally {
      setBusy(false);
      setRound((current) => current + 1);
    }
  };

  if (codeId) {
    return (
      <Narrow>
        <CodeStep
          email={draft.email.trim()}
          onBack={() => setCodeId(null)}
          onResend={async () => {
            await change("POST", `/api/codes/${codeId}/resend`);
          }}
          onVerify={async (code) => {
            const { cycleId, existing } = await change<Verified>("POST", `/api/codes/${codeId}/verify`, { code });
            writeDraft(draftKey, null);
            navigate(`/me/${cycleId}`, { replace: true, state: { existing } });
          }}
        />
      </Narrow>
    );
  }

  return (
    <Narrow>
      <p className="type-headline text-brass">{chapter.name}</p>
      <h1 className="type-display mt-1">{cycle.name}</h1>
      <p className="mt-3 text-lg text-chalk">
        Register by {formatZoned(cycle.deadlineAt, chapter.timeZone)}. It takes about three minutes.{" "}
        <a className="link" href={`/me/${cycle.id}`}>
          Already registered?
        </a>
      </p>

      <form className="mt-9" onSubmit={submit}>
        <PersonFields
          draft={draft}
          onChange={setDraft}
          questions={form.questions}
          problems={problems}
          memberWord={chapter.memberWord}
          showEmail
          currentPhoto={null}
          photo={photo}
          onPhoto={setPhoto}
        />

        <section className="panel mt-9 space-y-2 p-5 text-chalk">
          <h2 className="type-headline text-ivory">Your information</h2>
          <p>
            {chapter.name} uses this to get to know you and decide on membership. Every {chapter.memberWord} can see
            your name, photo and answers, except those marked for recruitment chairs. Only chairs see your email.
            Members may also write comments about meeting you.
          </p>
          <p>
            Comments are erased 30 days after recruitment ends, and the rest within a year. Backups can keep erased data
            for up to 30 more days.
          </p>
          <p>
            To see, fix or erase yours sooner, contact {chapter.contactName} at{" "}
            <a className="link wrap-anywhere" href={`mailto:${chapter.contactEmail}`}>
              {chapter.contactEmail}
            </a>
            .
          </p>
        </section>

        <div className="mt-6">
          <Turnstile siteKey={turnstileSiteKey} round={round} onToken={setHuman} />
        </div>
        <ErrorText>{error}</ErrorText>
        <button type="submit" className="btn btn-lg btn-primary mt-4 w-full" disabled={busy || !human}>
          {busy ? "Sending" : "Register"}
        </button>
      </form>
    </Narrow>
  );
}
