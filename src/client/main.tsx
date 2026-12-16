import { MotionConfig } from "motion/react";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { CenteredMessage } from "./components/Status";
import "./index.css";
import { Brother } from "./screens/Brother";
import { Join } from "./screens/Join";

// Phones only need the join page and ballot, so the host and projector screens load on demand.
const Host = lazy(() => import("./screens/Host").then((module) => ({ default: module.Host })));
const Projector = lazy(() => import("./screens/Projector").then((module) => ({ default: module.Projector })));

const Chairs = lazy(() => import("./chapter/ChairRoutes"));
const Pnms = lazy(() => import("./chapter/PnmRoutes"));

// The chapter screens define their own routes, so they only match under a "*" route.
function Elsewhere() {
  const section = useLocation().pathname.split("/")[1]!;
  if (["sign-in", "invite", "c"].includes(section)) return <Chairs />;
  if (["apply", "me", "e"].includes(section)) return <Pnms />;
  return (
    <CenteredMessage title="Page not found">
      <a className="link" href="/">
        Go to the join page
      </a>
    </CenteredMessage>
  );
}

// Brothers vote at /r, the host runs the room at /host, and the projector shows it at /p.
// Chairs work under /c, and PNMs register at /apply, check in at /e and come back at /me.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <BrowserRouter>
          <Suspense fallback={<CenteredMessage title="Loading" />}>
            <Routes>
              <Route path="/" element={<Join />} />
              <Route path="/r/:code" element={<Brother />} />
              <Route path="/host/:code" element={<Host />} />
              <Route path="/p/:code" element={<Projector />} />
              <Route path="*" element={<Elsewhere />} />
            </Routes>
          </Suspense>
        </BrowserRouter>
      </ErrorBoundary>
    </MotionConfig>
  </StrictMode>,
);
