import { useEffect, useRef, useState } from "react";

interface TurnstileApi {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

function load(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve((window as unknown as { turnstile: TurnstileApi }).turnstile);
    script.onerror = () => {
      loading = null;
      reject(new Error("blocked"));
    };
    document.head.append(script);
  });
  return loading;
}

// Cloudflare's check that a person is there. A token works once, so change `round` after using one.
export function Turnstile({
  siteKey,
  round,
  onToken,
}: {
  siteKey: string;
  round: number;
  onToken: (token: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const report = useRef(onToken);
  report.current = onToken;
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let id: string | undefined;
    let api: TurnstileApi | undefined;
    let stopped = false;
    report.current(null);

    load().then(
      (loaded) => {
        if (stopped || !box.current) return;
        api = loaded;
        id = api.render(box.current, {
          sitekey: siteKey,
          theme: "dark",
          size: "flexible",
          callback: (token: string) => report.current(token),
          "expired-callback": () => report.current(null),
        });
      },
      () => setBlocked(true),
    );
    return () => {
      stopped = true;
      if (id) api?.remove(id);
    };
  }, [siteKey, round]);

  if (blocked) {
    return (
      <p role="alert" className="text-alert">
        The human check couldn't load. Turn off any ad blocker for this page, then reload it.
      </p>
    );
  }
  return <div ref={box} className="min-h-16" />;
}
