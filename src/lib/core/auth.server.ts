import { isIP } from "node:net";
import { timingSafeEqual, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { AppError } from "./errors.ts";

export type Principal = { owner: string; actor: string; mode: "tailnet" | "bearer" | "dev" };
type Env = Record<string, string | undefined>;
function trustedProxies(env: Env) {
  const source = env.TALLY_AGENT_TRUSTED_PROXY_IPS?.trim();
  if (!source) return [];
  return source.split(",").map((s) => s.trim()).filter((s) => isIP(s));
}
function socketIp(request: Request) {
  const ip = (request as Request & { ip?: unknown }).ip;
  return typeof ip === "string" ? ip.replace(/^::ffff:/, "") : "";
}
function tokens(env: Env): string[] {
  const inline = env.TALLY_ACCESS_TOKENS?.trim();
  const file = env.TALLY_ACCESS_TOKENS_FILE?.trim();
  const raw = inline || (file ? readFileSync(file, "utf8") : "");
  return raw.split(/[\n,]/).map((s) => s.trim()).filter((s) => s.length >= 24);
}
export function authMode(env: Env = process.env): Principal["mode"] {
  const mode = env.TALLY_AGENT_AUTH_MODE?.trim();
  if (mode === "tailnet" || mode === "bearer" || mode === "dev") return mode;
  return env.NODE_ENV === "production" ? "tailnet" : "dev";
}
export function workspaceId(env: Env = process.env) {
  const id = env.TALLY_AGENT_WORKSPACE_ID?.trim() || "personal";
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new AppError("misconfigured", "Invalid workspace id.", 503);
  return id;
}
/**
 * Tailnet mode trusts only requests that arrived through the local proxy chain
 * (Tailscale Serve → Caddy → app): verified socket IP, a two-hop X-Forwarded-For whose
 * first hop is a CGNAT tailnet address, the canonical host, HTTPS, and no Funnel header.
 */
export function authenticate(request: Request, env: Env = process.env): Principal {
  const owner = workspaceId(env);
  const mode = authMode(env);
  const method = request.method.toUpperCase();
  const isWrite = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (mode === "dev") {
    const url = new URL(request.url);
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname) && !url.hostname.endsWith(".ts.net")) throw new AppError("private_route_required", "Dev auth mode only serves loopback.", 403);
    return { owner, actor: "dev", mode };
  }
  const bearer = request.headers.get("authorization");
  if (bearer?.startsWith("Bearer ")) {
    const presented = bearer.slice(7).trim();
    const digest = createHash("sha256").update(presented).digest();
    const ok = tokens(env).some((t) => { const d = createHash("sha256").update(t).digest(); return d.length === digest.length && timingSafeEqual(d, digest); });
    if (!ok) throw new AppError("unauthorized", "Invalid access token.", 401);
    return { owner, actor: "token", mode: "bearer" };
  }
  if (mode === "bearer") throw new AppError("unauthorized", "Provide a bearer access token.", 401);
  const canonical = env.TALLY_AGENT_PUBLIC_ORIGIN ? new URL(env.TALLY_AGENT_PUBLIC_ORIGIN) : null;
  if (!canonical) throw new AppError("misconfigured", "TALLY_AGENT_PUBLIC_ORIGIN is not set.", 503);
  const proxies = trustedProxies(env);
  const ip = socketIp(request);
  const chain = (request.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const peer = chain[0] ?? "";
  const tailnetPeer = isIP(peer) === 4 ? peer.startsWith("100.") && Number(peer.split(".")[1]) >= 64 && Number(peer.split(".")[1]) <= 127 : isIP(peer) === 6 && peer.toLowerCase().startsWith("fd7a:115c:a1e0:");
  const ok = proxies.includes(ip) && chain.length === 2 && ["127.0.0.1", "::1"].includes(chain[1]) && tailnetPeer && !request.headers.has("tailscale-funnel-request") && request.headers.get("x-forwarded-host") === canonical.host && request.headers.get("x-forwarded-proto") === "https";
  if (!ok) throw new AppError("private_route_required", "Use the private Tailscale URL.", 403);
  const origin = request.headers.get("origin");
  if (origin && origin !== canonical.origin) throw new AppError("invalid_origin", "Cross-origin requests are not allowed.", 403);
  if (isWrite && request.headers.get("sec-fetch-site") === "cross-site") throw new AppError("invalid_origin", "Cross-site writes are not allowed.", 403);
  return { owner, actor: `tailnet:${peer}`, mode: "tailnet" };
}
