import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link, Navigate, Outlet, Route, Routes, useOutletContext, useParams } from "react-router-dom";
import type { ChapterInfo } from "../../shared/api";
import { CenteredMessage } from "../components/Status";
import { ApiFailure, change, get, messageOf, queryClient } from "./api";
import { CyclePage } from "./CyclePage";
import { Cycles } from "./Cycles";
import { EventList, EventPage } from "./EventPage";
import { EventPoster } from "./EventPoster";
import { Invite, SignIn, signInPath, useMe } from "./SignIn";

// Pages for people with an account.
export default function ChairRoutes() {
  return (
    <QueryClientProvider client={queryClient}>
      <Routes>
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/invite" element={<Invite />} />
        <Route path="/c" element={<Chapters />} />
        <Route path="/c/:slug" element={<ChapterFrame />}>
          <Route index element={<Home />} />
          <Route path="events/:eventId" element={<EventPage />} />
          <Route path="cycles/:cycleId" element={<CyclePage />} />
          <Route path="cycles/:cycleId/events/:eventId/print" element={<EventPoster />} />
        </Route>
        <Route path="*" element={<CenteredMessage title="Page not found" />} />
      </Routes>
    </QueryClientProvider>
  );
}

// Sends signed-out people to sign in and back, and explains anything else.
export function LoadError({ error }: { error: Error }) {
  if (error instanceof ApiFailure && error.status === 401) return <Navigate to={signInPath()} replace />;
  const missing = error instanceof ApiFailure && error.status === 404;
  return (
    <CenteredMessage title={missing ? "Nothing here" : "Couldn't load this page"}>
      {missing ? "It may have moved, or you may not belong to this chapter." : messageOf(error)}
      <Link className="link mt-4 block" to="/c">
        My chapters
      </Link>
    </CenteredMessage>
  );
}

const signOut = () => void change("POST", "/api/auth/sign-out").then(() => location.assign("/"));

// Most people have one chapter and go straight to it.
function Chapters() {
  const { data: me, error } = useMe();
  if (error && !me) return <LoadError error={error} />;
  if (!me) return <CenteredMessage title="Loading" />;
  if (me.chapters.length === 1) return <Navigate to={`/c/${me.chapters[0]!.slug}`} replace />;

  return (
    <CenteredMessage title="My chapters">
      {me.chapters.length === 0 && <p>{me.email} doesn't belong to a chapter. Ask yours for an invitation.</p>}
      {me.chapters.map(({ slug, name }) => (
        <Link key={slug} className="btn btn-lg btn-secondary mt-3 w-full" to={`/c/${slug}`}>
          {name}
        </Link>
      ))}
      <button type="button" className="link mt-6" onClick={signOut}>
        Sign out
      </button>
    </CenteredMessage>
  );
}

export const useChapter = () => useOutletContext<ChapterInfo>();

// Chairs start at their cycles, and helpers at the events they help with.
function Home() {
  return useChapter().roles.includes("chair") ? <Cycles /> : <EventList />;
}

function ChapterFrame() {
  const { slug, cycleId } = useParams() as { slug: string; cycleId?: string };
  const helperPage = cycleId === undefined;
  const { data: chapter, error } = useQuery({
    queryKey: ["chapter", slug],
    queryFn: () => get<ChapterInfo>(`/api/chapters/${slug}`),
  });
  if (error && !chapter) return <LoadError error={error} />;
  if (!chapter) return <CenteredMessage title="Loading" />;
  // Helpers only get the pages that ask for nothing more. The server refuses the rest either way.
  if (!chapter.roles.includes("chair") && !(chapter.roles.includes("helper") && helperPage)) {
    return <CenteredMessage title={chapter.name}>There's nothing here for your role yet.</CenteredMessage>;
  }

  return (
    <div className="mx-auto max-w-4xl px-5 py-6 sm:px-8">
      <header className="flex items-center justify-between gap-4 border-b border-hairline pb-4 print:hidden">
        <Link to={`/c/${slug}`} className="type-headline truncate">
          {chapter.name}
        </Link>
        <button type="button" className="link shrink-0" onClick={signOut}>
          Sign out
        </button>
      </header>
      <main className="pt-7 pb-16">
        <Outlet context={chapter} />
      </main>
    </div>
  );
}

// A titled panel, used across the chairs' pages.
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel p-5">
      <h2 className="type-headline">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}
