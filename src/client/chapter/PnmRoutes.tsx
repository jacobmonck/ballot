import { QueryClientProvider } from "@tanstack/react-query";
import { Route, Routes } from "react-router-dom";
import { CenteredMessage } from "../components/Status";
import { queryClient } from "./api";
import { Apply } from "./Apply";
import { CheckIn } from "./CheckIn";
import { MyRegistration } from "./MyRegistration";

// Pages for PNMs, loaded apart from the chairs' so a phone downloads less.
export default function PnmRoutes() {
  return (
    <QueryClientProvider client={queryClient}>
      <Routes>
        <Route path="/apply/:token" element={<Apply />} />
        <Route path="/e/:token" element={<CheckIn />} />
        <Route path="/me/:cycleId" element={<MyRegistration />} />
        <Route path="*" element={<CenteredMessage title="This link is incomplete" />} />
      </Routes>
    </QueryClientProvider>
  );
}
