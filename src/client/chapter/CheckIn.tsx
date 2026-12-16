import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import type { MyRegistration, PublicEvent, PublicForm } from "../../shared/api";
import { formatEvent, formatTime } from "../../shared/time";
import { PnmPhoto } from "../components/PnmPhoto";
import { CenteredMessage } from "../components/Status";
import { ApiFailure, change, get, messageOf } from "./api";
import { Form } from "./Apply";
import { ErrorText, Narrow } from "./Field";
import { ComeBack } from "./MyRegistration";
import { readWaitingCode } from "./waitingCode";

// So a page opened early turns into a check-in page by itself.
const REFRESH_MS = 30_000;

const registerPath = (token: string) => `/api/events/${encodeURIComponent(token)}/register`;

// What the code by the door opens. Loading it never checks anyone in, because previews and reloads load it too.
export function CheckIn() {
  const token = useParams().token!;
  const { data, error } = useQuery({
    queryKey: ["event", token],
    queryFn: () => get<PublicEvent>(`/api/events/${encodeURIComponent(token)}`),
    refetchInterval: REFRESH_MS,
  });

  const missing = error instanceof ApiFailure && error.status === 404;
  // Deleting an event takes it off phones that already have it open, except where someone is entering a code. That
  // still registers them.
  if (error && (!data || (missing && !readWaitingCode(registerPath(token))))) {
    return (
      <CenteredMessage title={missing ? "This code doesn't work any more" : "Couldn't load this page"}>
        {missing ? "Ask someone at the event." : messageOf(error)}
      </CenteredMessage>
    );
  }
  if (!data) return <CenteredMessage title="Loading" />;
  return <Door token={token} data={data} />;
}

function Door({ token, data }: { token: string; data: PublicEvent }) {
  const { chapter, cycle, event, checkIn: state } = data;
  const client = useQueryClient();
  const {
    data: mine,
    error: mineError,
    isPending,
  } = useQuery({
    queryKey: ["mine", cycle.id],
    queryFn: () => get<MyRegistration>(`/api/pnm/${cycle.id}`),
  });
  const submitTo = registerPath(token);
  // After a reload, anyone with a code to enter goes back to entering it.
  const [step, setStep] = useState<"choose" | "return" | "new">(() =>
    readWaitingCode(submitTo) ? "new" : readWaitingCode(cycle.id) ? "return" : "choose",
  );
  // Held still, so a refresh or the event ending can't take the form away from someone typing.
  const formNow = {
    chapter,
    cycle,
    form: data.form ?? { version: 0, questions: [] },
    turnstileSiteKey: data.turnstileSiteKey,
  };
  const [signUp, setSignUp] = useState<PublicForm>(formNow);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = `${event.title}, ${chapter.name}`;
  }, [event.title, chapter.name]);

  const checkIn = async (rejoin = false) => {
    setError(null);
    setBusy(true);
    try {
      await change("POST", `/api/pnm/${cycle.id}/check-in`, { event: token, rejoin });
    } catch (failure) {
      // Someone who withdrew is asked on the next screen.
      if (!(failure instanceof ApiFailure && failure.code === "withdrawn")) setError(messageOf(failure));
      // The event may have been deleted since this page loaded.
      if (failure instanceof ApiFailure && failure.status === 404) {
        await client.invalidateQueries({ queryKey: ["event", token] });
      }
    } finally {
      setBusy(false);
    }
    await client.invalidateQueries({ queryKey: ["mine", cycle.id] });
  };

  if (step === "new") {
    return (
      <Form
        data={signUp}
        submitTo={submitTo}
        atEvent
        intro={
          <>
            Register to check in to {event.title}. It takes about three minutes.{" "}
            <button type="button" className="link" onClick={() => setStep("return")}>
              Already registered?
            </button>
          </>
        }
        onDone={() => {
          setStep("choose");
          void client.resetQueries({ queryKey: ["mine", cycle.id] });
        }}
      />
    );
  }

  if (isPending) return <CenteredMessage title="Loading" />;
  const signedOut = mineError instanceof ApiFailure && mineError.status === 401;
  if (!mine && !signedOut) {
    return <CenteredMessage title="Couldn't load this page">{messageOf(mineError)}</CenteredMessage>;
  }

  const page = (body: ReactNode) => (
    <Narrow>
      <p className="type-headline text-brass">{chapter.name}</p>
      <h1 className="type-display mt-1 wrap-anywhere">{event.title}</h1>
      <p className="mt-2 text-lg wrap-anywhere text-chalk">
        {formatEvent(event.startsAt, chapter.timeZone)}, {event.place}
      </p>
      {event.description && <p className="mt-3 wrap-anywhere whitespace-pre-wrap text-chalk">{event.description}</p>}
      <div className="mt-9">{body}</div>
      <ErrorText>{error}</ErrorText>
    </Narrow>
  );

  const at = mine && !signedOut ? mine.events.find(({ id }) => id === event.id)?.checkedInAt : null;
  const who = mine && !signedOut && (
    <div className="flex items-center gap-4">
      <PnmPhoto name={mine.pnm.name} url={mine.pnm.photoUrl} className="size-20 shrink-0 rounded-2xl text-2xl" />
      <p className="type-title min-w-0 wrap-anywhere">{mine.pnm.preferredName ?? mine.pnm.name}</p>
    </div>
  );
  const mineLink = (
    <a className="link mt-8 block text-center" href={`/me/${cycle.id}`}>
      See my registration
    </a>
  );

  if (who && at) {
    return page(
      <>
        {who}
        <p role="status" className="type-display mt-7">
          You're in
        </p>
        <p className="mt-1 text-lg text-chalk">Checked in at {formatTime(at, chapter.timeZone)}.</p>
        {mineLink}
      </>,
    );
  }

  if (state !== "open") {
    return page(
      <>
        <p className="text-lg">
          {state === "early"
            ? "Check-in opens 30 minutes before the event. Scan the code again then."
            : "This event is over."}
        </p>
        {who
          ? mineLink
          : data.applyUrl && (
              <a className="btn btn-lg btn-primary mt-7 w-full" href={data.applyUrl}>
                Register
              </a>
            )}
      </>,
    );
  }

  if (who) {
    const withdrawn = mine?.pnm.status === "withdrawn";
    return page(
      <>
        {who}
        {withdrawn && <p className="mt-5 text-chalk">You withdrew earlier. Checking in registers you again.</p>}
        <button
          type="button"
          className="btn btn-lg btn-primary mt-7 w-full"
          disabled={busy}
          onClick={() => void checkIn(withdrawn)}
        >
          {withdrawn ? "Rejoin and check in" : "Check in"}
        </button>
        <button
          type="button"
          className="link mx-auto mt-6 block"
          onClick={() => {
            setError(null);
            change("POST", `/api/pnm/${cycle.id}/sign-out`)
              .then(() => client.resetQueries({ queryKey: ["mine", cycle.id] }))
              .catch((failure: unknown) => setError(messageOf(failure)));
          }}
        >
          Not you?
        </button>
      </>,
    );
  }

  if (step === "return") {
    return (
      <ComeBack
        cycleId={cycle.id}
        title="Check in"
        hint="No email? Someone at the check-in table can check you in. If you never registered, go back and choose I'm new."
        onVerified={() => checkIn()}
        onBack={() => setStep("choose")}
      />
    );
  }

  return page(
    <div className="space-y-3">
      <button type="button" className="btn btn-lg btn-primary w-full" onClick={() => setStep("return")}>
        I've registered
      </button>
      {data.form && (
        <button
          type="button"
          className="btn btn-lg btn-secondary w-full"
          onClick={() => {
            setSignUp(formNow);
            setStep("new");
            window.scrollTo(0, 0);
          }}
        >
          I'm new
        </button>
      )}
    </div>,
  );
}
