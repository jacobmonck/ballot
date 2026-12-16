import { QueryClient } from "@tanstack/react-query";
import type { ApiError } from "../../shared/api";

// A request the server refused, or one that never reached it.
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly problems: Record<string, string> = {},
  ) {
    super(message);
  }
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiFailure(0, "offline", "Could not reach Ballot. Check your connection and try again.");
  }
  if (response.ok) return response;

  const body = (await response.json().catch(() => ({}))) as Partial<ApiError>;
  const message = body.error ?? "Something went wrong. Try that again.";
  throw new ApiFailure(response.status, body.code ?? "unknown", message, body.problems);
}

export async function get<T>(path: string): Promise<T> {
  return (await send(path)).json() as Promise<T>;
}

export async function getFile(path: string): Promise<Blob> {
  return (await send(path)).blob();
}

export async function change<T = unknown>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body: unknown = {},
): Promise<T> {
  const response = await send(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (response.status === 204 ? undefined : await response.json()) as T;
}

// Sends form answers, with a photo when there is a new one.
export async function upload<T>(method: "POST" | "PUT", path: string, data: unknown, photo: Blob | null): Promise<T> {
  const form = new FormData();
  form.set("data", JSON.stringify(data));
  if (photo) form.set("photo", photo, "photo.jpg");
  return (await send(path, { method, body: form })).json() as Promise<T>;
}

export const messageOf = (error: unknown) =>
  error instanceof ApiFailure ? error.message : "Something went wrong. Try that again.";

// A refusal won't change by asking again, so only a lost connection or a server fault is retried.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (failures, error) =>
        failures < 2 && !(error instanceof ApiFailure && error.status >= 400 && error.status < 500),
    },
  },
});
