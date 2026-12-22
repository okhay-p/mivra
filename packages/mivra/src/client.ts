import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readRemoteServer } from "../../server/src/credentials.js";
import { TOKEN_FILE } from "../../server/src/security.js";
import { running } from "./state.js";

/** Error raised when reaching or calling Mivra's HTTP API fails cleanly. */
export class ApiError extends Error {}

/** Mivra's Host guard refused the name in the address (ADR-013), which is fixed where Mivra runs. */
export const hostRefused = (url: string) =>
  new ApiError(`Mivra at ${url} doesn't accept requests for ${new URL(url).hostname}. Add it to MIVRA_ALLOWED_HOSTS where Mivra runs, and restart it.`);

/** A redirect isn't followed with the token, so name where it goes instead. */
export const redirected = (url: string, res: Response) => {
  const location = res.headers.get("location");
  return new ApiError(`${url} redirects${location ? ` to ${location}` : ""}, which Mivra doesn't follow. Use Mivra's own address: \`mivra link --server <url>\`.`);
};

/** Says whether there's a Mivra at the address, without the token, so a wrong address isn't mistaken for a wrong token. */
export async function isMivra(url: string): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch(`${url}/api/health`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  } catch {
    return false;
  }
  if (res.status >= 300 && res.status < 400) throw redirected(url, res);
  const body = (await res.json().catch(() => ({}))) as { ok?: unknown; error?: unknown };
  // The Host guard answers before every route, health included, so a missing MIVRA_ALLOWED_HOSTS shows up here first.
  if (res.status === 403 && body.error === "Host not allowed") throw hostRefused(url);
  return res.ok && body.ok === true;
}

/**
 * How to reach Mivra: the remote one saved with `mivra link --server` (ADR-016), else the one running from this data
 * dir, with its token, as `mivra import` finds it.
 */
export async function resolveServer(dataDir: string): Promise<{ url: string; token: string; remote: boolean }> {
  const remote = readRemoteServer(dataDir);
  if (remote) return { ...remote, remote: true };
  const local = await running(dataDir);
  if (!local) throw new ApiError("Mivra isn't running. Start it with `mivra start --detach`, then try again.");
  try {
    return { url: local.url, token: readFileSync(join(dataDir, TOKEN_FILE), "utf8").trim(), remote: false };
  } catch {
    throw new ApiError(`Couldn't read Mivra's API token from ${join(dataDir, TOKEN_FILE)}.`);
  }
}

export type ApiCall = (path: string, init?: RequestInit, timeoutMs?: number, abortSignal?: AbortSignal) => Promise<unknown>;

/** Calls Mivra's API. Errors name what to fix and never include the token. */
export function createApiClient({ url, token, remote }: { url: string; token: string; remote: boolean }): ApiCall {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const relink = `Get its token from Settings → Connect a CLI, or \`mivra token\` where it runs, and run \`mivra link --server ${url}\` again.`;
  return async (path: string, init: RequestInit = {}, timeoutMs = 30_000, abortSignal?: AbortSignal) => {
    let res: Response;
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = abortSignal ? AbortSignal.any([timeout, abortSignal]) : timeout;
    try {
      // A redirect isn't followed: the token goes only to the address the learner gave.
      res = await fetch(`${url}/api${path}`, { ...init, headers, redirect: "manual", signal });
    } catch (error) {
      if (abortSignal?.aborted) throw error;
      throw new ApiError(remote ? `Couldn't reach Mivra at ${url}. Check it's running and that this computer can reach it.` : `Couldn't reach Mivra at ${url}.`);
    }
    if (res.ok) return res.json() as Promise<unknown>;
    if (res.status >= 300 && res.status < 400) throw redirected(url, res);
    const message = ((await res.json().catch(() => ({}))) as { error?: unknown }).error;
    if (remote && res.status === 401) throw new ApiError(`Mivra at ${url} didn't accept the token. ${relink}`);
    if (remote && res.status === 403 && message === "Host not allowed") throw hostRefused(url);
    throw new ApiError(typeof message === "string" ? message : `Mivra answered ${res.status}.`);
  };
}

export async function connect(dataDir: string): Promise<{ url: string; remote: boolean; call: ApiCall }> {
  const found = await resolveServer(dataDir);
  return { url: found.url, remote: found.remote, call: createApiClient(found) };
}
