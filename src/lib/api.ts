import { QueryClient, useMutation, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import { toast } from "sonner";
import type { Currency } from "@/lib/core/money";

export class ApiError extends Error {
  code: string; status: number; details: unknown;
  constructor(code: string, message: string, status: number, details?: unknown) { super(message); this.code = code; this.status = status; this.details = details; }
}
export function apiBase() {
  const base = import.meta.env.BASE_URL || "/";
  return `${base.endsWith("/") ? base : `${base}/`}api/v3`;
}
export async function call<T = any>(op: string, args: Record<string, unknown> = {}, init: { idempotencyKey?: string; signal?: AbortSignal } = {}): Promise<T> {
  const response = await fetch(`${apiBase()}/op/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tally-request": "1", ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}) },
    body: JSON.stringify(args),
    signal: init.signal,
    credentials: "same-origin",
  });
  const body = await response.json().catch(() => ({ ok: false, error: { code: "bad_response", message: `HTTP ${response.status}` } }));
  if (!response.ok || !body.ok) throw new ApiError(body.error?.code ?? "error", body.error?.message ?? `HTTP ${response.status}`, response.status, body.error?.details);
  return body.result as T;
}
export async function uploadFile(file: File, currency: Currency) {
  const response = await fetch(`${apiBase()}/files?currency=${currency}`, { method: "POST", headers: { "content-type": file.type || "application/octet-stream", "x-file-name": encodeURIComponent(file.name), "x-tally-request": "1" }, body: file });
  const body = await response.json();
  if (!response.ok || !body.ok) throw new ApiError(body.error?.code ?? "error", body.error?.message ?? "Upload failed", response.status);
  return body.result as { id: string; sha256: string; existing: boolean; name: string; mime: string; bytes: number };
}
export async function aiRequest<T = any>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBase()}/ai/${path}`, { ...init, headers: { "content-type": "application/json", "x-tally-request": "1", ...(init?.headers ?? {}) } });
  const body = await response.json().catch(() => ({ ok: false }));
  if (!response.ok || !body.ok) throw new ApiError(body.error?.code ?? "error", body.error?.message ?? `HTTP ${response.status}`, response.status);
  return body.result as T;
}
export const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 20_000, retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2, refetchOnWindowFocus: true } } });

export function useOp<T = any>(op: string, args: Record<string, unknown> = {}, options: Partial<UseQueryOptions<T, ApiError>> = {}) {
  return useQuery<T, ApiError>({ queryKey: [op, args], queryFn: ({ signal }) => call<T>(op, args, { signal }), ...options });
}
/** Mutation helper: runs an op, toasts errors, and invalidates everything (the dataset is small and server-computed). */
export function useAction<T = any, V extends Record<string, unknown> = Record<string, unknown>>(op: string, opts: { success?: string | ((result: T) => string); invalidate?: boolean; onSuccess?: (result: T, vars: V) => void } = {}) {
  const qc = useQueryClient();
  return useMutation<T, ApiError, V>({
    mutationFn: (vars) => call<T>(op, vars, { idempotencyKey: crypto.randomUUID() }),
    onSuccess: (result, vars) => {
      if (opts.invalidate !== false) void qc.invalidateQueries();
      if (opts.success) toast.success(typeof opts.success === "function" ? opts.success(result) : opts.success);
      opts.onSuccess?.(result, vars);
    },
    onError: (error) => toast.error(error.message),
  });
}
export function invalidateAll() {
  return queryClient.invalidateQueries();
}
