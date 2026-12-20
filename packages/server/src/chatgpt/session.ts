import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { z } from "zod";
import { CALLBACK_PATH, ChatGptError, TERMINAL_REFRESH_ERRORS, createOAuthClient, readCallback, type Authorization, type OAuthClient, type Tokens } from "./oauth.js";

export const CHATGPT_FILE = "chatgpt.json";
/** The callback port OpenAI's examples use. Any port works; this one is tried first. */
export const CALLBACK_PORT = 1455;
/** How long a sign-in waits for the browser to come back. */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
/** Access tokens last an hour; one with less than this left is renewed before it's used. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** How long a cross-process refresh lock may sit before another process treats it as stale. */
const REFRESH_LOCK_STALE_MS = 30_000;
/** How long a process waits for another process's refresh lock before failing retryably. */
const REFRESH_LOCK_WAIT_MS = 20_000;
const SIGNED_OUT = "Sign in with ChatGPT under Model providers first.";

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const TokensSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.number(),
  scopes: z.array(z.string()),
  idToken: z.string().min(1),
});

const FileSchema = z.object({
  version: z.literal(1),
  /** Sent as `ext_agent_host_id`: made once per install, never a secret. */
  hostId: z.string().min(1).max(200),
  /** The client id ChatGPT issued for this account, kept after sign-out so signing in again reuses it. */
  registration: z.object({ clientId: z.string().min(1), subject: z.string().min(1), email: z.string().nullable(), name: z.string().nullable() }).nullable(),
  tokens: TokensSchema.nullable(),
  /** Why the learner was signed out, when Mivra did it (an expired session, say). */
  notice: z.string().nullable(),
  /** The one-time "You're using your ChatGPT plan" dialog has been shown (OpenAI's guidelines: once, ever). */
  welcomed: z.boolean().default(false),
});
export type ChatGptFile = z.infer<typeof FileSchema>;

export interface ChatGptFileStore {
  load(): ChatGptFile | undefined;
  save(file: ChatGptFile): void;
  /** Serializes token refreshes across processes sharing the same credential file. */
  withRefreshLock?<T>(fn: () => Promise<T>): Promise<T>;
}

/** `chatgpt.json` in the data dir: mode 0600, written atomically, read fresh on every use (ADR-015). */
export function chatGptFileStore(dataDir: string): ChatGptFileStore {
  const path = join(dataDir, CHATGPT_FILE);
  const lockPath = `${path}.refresh.lock`;
  let warned = false;
  return {
    load() {
      let text: string;
      try {
        text = readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
      const parsed = FileSchema.safeParse((() => {
        try {
          return JSON.parse(text);
        } catch {
          return undefined;
        }
      })());
      if (parsed.success) return parsed.data;
      if (!warned) console.warn(`${path} isn't valid, so the ChatGPT sign-in in it is ignored. Sign in again to replace it.`);
      warned = true;
      return undefined;
    },
    save(file) {
      mkdirSync(dataDir, { recursive: true });
      const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
        chmodSync(temp, 0o600);
        renameSync(temp, path);
      } catch (error) {
        rmSync(temp, { force: true });
        throw error;
      }
    },
    async withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
      mkdirSync(dataDir, { recursive: true });
      const owner = JSON.stringify({ pid: process.pid, token: randomBytes(8).toString("hex") });
      const deadline = Date.now() + REFRESH_LOCK_WAIT_MS;
      for (;;) {
        try {
          const fd = openSync(lockPath, "wx", 0o600);
          try {
            writeSync(fd, `${owner}\n`);
          } finally {
            closeSync(fd);
          }
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          let stale = false;
          try {
            const stat = statSync(lockPath);
            if (Date.now() - stat.mtimeMs > REFRESH_LOCK_STALE_MS) {
              stale = true;
            } else {
              const parsed = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: unknown };
              if (typeof parsed.pid === "number" && !isProcessAlive(parsed.pid)) stale = true;
            }
          } catch {
            // Lock vanished or is still being written by its owner; retry shortly.
          }
          if (stale) {
            rmSync(lockPath, { force: true });
            continue;
          }
          if (Date.now() >= deadline) {
            throw new ChatGptError("refresh_locked", "Another Mivra process is refreshing the ChatGPT sign-in. Try again shortly.", true);
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
      try {
        return await fn();
      } finally {
        try {
          if (readFileSync(lockPath, "utf8").trim() === owner) rmSync(lockPath, { force: true });
        } catch {
          // Already removed or replaced.
        }
      }
    },
  };
}

/** A file store held in memory, for tests. */
export function memoryChatGptStore(initial?: ChatGptFile): ChatGptFileStore & { current(): ChatGptFile | undefined } {
  let file = initial && structuredClone(initial);
  return { load: () => file && structuredClone(file), save: (next) => (file = structuredClone(next)), current: () => file };
}

/** What a client may know about the ChatGPT sign-in. Never a token. */
export interface ChatGptView {
  signedIn: boolean;
  email: string | null;
  name: string | null;
  /** A sign-in is waiting for the browser. */
  pending: boolean;
  /** An account signed in before, which "Sign in" reuses. */
  previous: string | null;
  /** Why the last sign-in failed or the learner was signed out. */
  notice: string | null;
  /** Signed in, and the one-time welcome hasn't been shown yet. */
  welcome: boolean;
}

export interface StartedSignIn {
  url: string;
  redirectUri: string;
  /** Settles when this sign-in finishes, fails, times out or is cancelled. */
  done: Promise<ChatGptView>;
}

export interface ChatGptSessionOptions {
  store: ChatGptFileStore;
  oauth?: OAuthClient;
  clock?: () => number;
  /** First port to listen on for the callback; 0 picks any free one. Falls back to any free port when taken. */
  callbackPort?: number;
  signInTimeoutMs?: number;
}

interface Pending {
  auth: Authorization;
  server: Server;
  /** Finished, failed, timed out or cancelled: no longer pending. */
  settled: boolean;
  /** A callback has been accepted and its code is being exchanged: still pending, but no second callback. */
  claimed: boolean;
  finish(result: ChatGptView): void;
  timer: NodeJS.Timeout;
}

/**
 * The learner's ChatGPT sign-in (ADR-015): starting and finishing it, keeping the access token fresh, and
 * signing out. Only the server's own process refreshes; it does so one refresh at a time.
 */
export function createChatGptSession({ store, oauth = createOAuthClient(), clock = Date.now, callbackPort = CALLBACK_PORT, signInTimeoutMs = SIGN_IN_TIMEOUT_MS }: ChatGptSessionOptions) {
  let pending: Pending | undefined;
  let refreshing: Promise<string> | undefined;
  /** The last sign-in's failure, until the next one starts. */
  let lastError: string | null = null;

  const load = (): ChatGptFile => store.load() ?? { version: 1, hostId: `urn:uuid:${randomUUID()}`, registration: null, tokens: null, notice: null, welcomed: false };
  const save = (file: ChatGptFile) => store.save(file);

  function view(): ChatGptView {
    const file = store.load();
    const signedIn = Boolean(file?.tokens && file.registration);
    return {
      signedIn,
      email: signedIn ? file!.registration!.email : null,
      name: signedIn ? file!.registration!.name : null,
      pending: pending !== undefined && !pending.settled,
      previous: !signedIn && file?.registration ? file.registration.email ?? "your previous account" : null,
      notice: lastError ?? (signedIn ? null : file?.notice ?? null),
      welcome: signedIn && !file!.welcomed,
    };
  }

  /** Whether `refreshToken` still belongs to the session on disk: a sign-out or new sign-in may have replaced it. */
  const stillCurrent = (clientId: string, refreshToken: string) => {
    const file = store.load();
    return file?.registration?.clientId === clientId && file.tokens?.refreshToken === refreshToken;
  };

  /** Ends the session that `refreshToken` belongs to, unless another has replaced it meanwhile. */
  function endSession(clientId: string, refreshToken: string, notice: string) {
    if (!stillCurrent(clientId, refreshToken)) return;
    save({ ...load(), tokens: null, notice });
  }

  async function refresh(): Promise<string> {
    const run = async (): Promise<string> => {
      // Read again after acquiring the cross-process lock: another process or the CLI may have refreshed,
      // signed in, or signed out while this refresh waited.
      const file = load();
      if (!file.tokens || !file.registration) throw new ChatGptError("signed_out", SIGNED_OUT);
      if (file.tokens.expiresAt - clock() > REFRESH_MARGIN_MS) return file.tokens.accessToken;
      const { clientId, subject } = file.registration;
      const spent = file.tokens.refreshToken;
      let tokens: Tokens;
      try {
        tokens = await oauth.refresh(clientId, file.tokens);
      } catch (error) {
        if (error instanceof ChatGptError && (TERMINAL_REFRESH_ERRORS.has(error.code) || error.code === "scope_not_granted")) endSession(clientId, spent, error.message);
        throw error;
      }
      // The learner signed out (or in to another account) while this refresh was out: don't bring the old session
      // back. End the renewed one at OpenAI too, since revoking the old token didn't cover it.
      if (!stillCurrent(clientId, spent)) {
        void oauth.revoke(clientId, tokens.refreshToken);
        throw new ChatGptError("signed_out", SIGNED_OUT);
      }
      // The old refresh token is spent: save the new one before anything else can fail.
      save({ ...load(), tokens, notice: null });
      if (tokens.idToken !== file.tokens.idToken) {
        try {
          const identity = await oauth.verifyIdToken(tokens.idToken, clientId);
          if (identity.subject !== subject) throw new ChatGptError("account_mismatch", "ChatGPT renewed the sign-in for a different account.");
        } catch (error) {
          // An unreachable key service doesn't make the tokens wrong; a bad or foreign identity does.
          if (!(error instanceof ChatGptError) || error.retryable) return tokens.accessToken;
          endSession(clientId, tokens.refreshToken, "ChatGPT's renewed sign-in couldn't be verified. Sign in again under Model providers.");
          throw error;
        }
      }
      return tokens.accessToken;
    };
    return store.withRefreshLock ? store.withRefreshLock(run) : run();
  }

  /** Finishes the pending sign-in from a validated callback. Never throws: failures land in the view. */
  async function finish(current: Pending, callback: { code: string; clientId: string }): Promise<ChatGptView> {
    try {
      const { tokens, identity } = await oauth.exchange(current.auth, callback);
      // Cancelled or replaced while the code was being exchanged: honour that, and end the session it produced.
      if (current.settled) {
        void oauth.revoke(callback.clientId, tokens.refreshToken);
        return { ...view(), pending: false };
      }
      const file = load();
      if (current.auth.clientId && file.registration && file.registration.subject !== identity.subject) {
        throw new ChatGptError("account_mismatch", `You signed in to a different account than ${file.registration.email ?? "before"}. To switch accounts, choose "Use a different account".`);
      }
      save({ ...file, registration: { clientId: callback.clientId, subject: identity.subject, email: identity.email, name: identity.name }, tokens, notice: null });
      lastError = null;
    } catch (error) {
      lastError = error instanceof ChatGptError ? error.message : "Sign-in with ChatGPT failed. Try again.";
    }
    const result = { ...view(), pending: false };
    current.finish(result);
    return result;
  }

  /**
   * Stops listening and settles the attempt's `done` (a no-op if it already settled with its result). A reply
   * being written still goes out; idle browser connections are dropped.
   */
  function close(current: Pending) {
    current.settled = true;
    clearTimeout(current.timer);
    current.server.close();
    current.server.closeIdleConnections();
    if (pending === current) pending = undefined;
    current.finish({ ...view(), pending: false });
  }

  async function listen(server: Server): Promise<number> {
    for (const port of callbackPort === 0 ? [0] : [callbackPort, 0]) {
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen({ port, host: "127.0.0.1" }, () => {
            server.off("error", reject);
            resolve();
          });
        });
        return (server.address() as AddressInfo).port;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw new ChatGptError("callback_port_unavailable", "Mivra couldn't listen for ChatGPT's answer. Try again.");
  }

  return {
    view,

    /** Changes when the learner signs in to another account or out, so what depends on the account can rebuild. */
    signature(): string {
      const file = store.load();
      return file?.tokens && file.registration ? file.registration.subject : "";
    },

    /** A valid access token, renewed first when it's close to expiring. Throws a ChatGptError when signed out. */
    accessToken(): Promise<string> {
      const file = store.load();
      if (!file?.tokens || !file.registration) return Promise.reject(new ChatGptError("signed_out", SIGNED_OUT));
      if (file.tokens.expiresAt - clock() > REFRESH_MARGIN_MS) return Promise.resolve(file.tokens.accessToken);
      refreshing ??= refresh().finally(() => (refreshing = undefined));
      return refreshing;
    },

    /**
     * Starts a sign-in: listens on 127.0.0.1 for the callback and returns the URL to open. A sign-in already
     * waiting is cancelled. `newAccount` registers afresh instead of reusing the saved registration.
     */
    async startSignIn({ newAccount = false }: { newAccount?: boolean } = {}): Promise<StartedSignIn> {
      if (pending) close(pending);
      lastError = null;
      const file = load();
      // Make the host id once, before the first authorize request names it.
      if (!store.load()) save(file);
      const registration = newAccount ? null : file.registration;
      let resolveDone!: (view: ChatGptView) => void;
      const done = new Promise<ChatGptView>((resolve) => (resolveDone = resolve));
      const server = createServer();
      server.requestTimeout = 30_000;
      server.headersTimeout = 10_000;
      const port = await listen(server);
      const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
      let auth: Authorization;
      try {
        auth = await oauth.authorize({ redirectUri, hostId: file.hostId, clientId: registration?.clientId, loginHint: registration?.email });
      } catch (error) {
        server.close();
        throw error;
      }
      const current: Pending = {
        auth,
        server,
        settled: false,
        claimed: false,
        finish: resolveDone,
        timer: setTimeout(() => {
          // An exchange under way finishes (or fails) on its own, within its request timeouts.
          if (current.settled || current.claimed) return;
          lastError = "Sign-in timed out. Start it again when you're ready.";
          close(current);
        }, signInTimeoutMs),
      };
      current.timer.unref();
      pending = current;

      server.on("request", (request, response) => {
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Referrer-Policy", "no-referrer");
        response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
        let url: URL | undefined;
        try {
          url = new URL(request.url ?? "/", redirectUri);
        } catch {
          // A malformed target (`//[/`, say) must not take the server down.
        }
        // Only the browser coming back to this exact address; anything else on the port is ignored.
        if (!url || request.method !== "GET" || request.headers.host !== `127.0.0.1:${port}` || url.pathname !== CALLBACK_PATH || current.settled || current.claimed) {
          response.writeHead(404).end("Not found");
          return;
        }
        const callback = readCallback(url.searchParams, auth);
        if (callback === "wrong-state") {
          response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" }).end(page("This sign-in link is out of date", "Go back to Mivra and start signing in again."));
          return;
        }
        const reply = (result: ChatGptView) =>
          response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
            result.signedIn
              ? page("Signed in to ChatGPT", "Mivra can now use your ChatGPT plan. You can close this tab and go back to Mivra.")
              : page("Sign-in didn't finish", `${result.notice ?? "Something went wrong."} Go back to Mivra to try again.`),
          );
        if (!callback.ok) {
          lastError = callback.error.message;
          close(current);
          const result = view();
          resolveDone(result);
          reply(result);
          return;
        }
        // Claim it at once so a second request can't exchange the same code. It stays pending until the
        // exchange is done, so a client polling meanwhile keeps waiting.
        current.claimed = true;
        void finish(current, callback).then((result) => {
          reply(result);
          close(current);
        });
      });
      return { url: auth.url, redirectUri, done };
    },

    /**
     * Finishes the pending sign-in from the address the browser ended on, for when the browser can't reach this
     * machine's 127.0.0.1 (Mivra on another computer, or in Docker).
     */
    async completeSignIn(address: string): Promise<ChatGptView> {
      const current = pending;
      if (!current || current.settled || current.claimed) throw new ChatGptError("no_sign_in", "No sign-in is waiting. Start one first.");
      let params: URLSearchParams;
      try {
        const trimmed = address.trim();
        params = trimmed.startsWith("http") ? new URL(trimmed).searchParams : new URLSearchParams(trimmed.replace(/^[^?]*\?/, ""));
      } catch {
        throw new ChatGptError("bad_address", "That isn't the address from the browser. Copy the whole address after approving.");
      }
      const callback = readCallback(params, current.auth);
      if (callback === "wrong-state") {
        throw new ChatGptError("wrong_state", params.has("state") ? "That address is from a different sign-in. Use the one from the sign-in you just started." : "That isn't the address from the browser. Copy the whole address after approving.");
      }
      if (!callback.ok) {
        lastError = callback.error.message;
        close(current);
        const result = view();
        current.finish(result);
        return result;
      }
      current.claimed = true;
      try {
        return await finish(current, callback);
      } finally {
        close(current);
      }
    },

    cancelSignIn() {
      if (pending) close(pending);
    },

    /** Signs out: ends the session at OpenAI and forgets the tokens, keeping the registration for next time. */
    async signOut(): Promise<{ revoked: boolean }> {
      const file = store.load();
      if (!file?.tokens || !file.registration) return { revoked: true };
      save({ ...file, tokens: null, notice: null });
      const revoked = await oauth.revoke(file.registration.clientId, file.tokens.refreshToken);
      lastError = revoked ? null : "Signed out of Mivra, but ChatGPT didn't confirm it. To be sure, disconnect Mivra in ChatGPT's settings.";
      return { revoked };
    },

    /** Records that the welcome dialog was shown, so it never shows again. */
    welcomed() {
      const file = store.load();
      if (file && !file.welcomed) save({ ...file, welcomed: true });
    },

    /** Stops listening for a callback; for shutdown and tests. */
    close() {
      if (pending) close(pending);
    },
  };
}

export type ChatGptSession = ReturnType<typeof createChatGptSession>;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mivra</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 16px;color:#1f1b16;background:#faf7f2}h1{font-size:1.4rem}@media (prefers-color-scheme:dark){body{color:#ece6dc;background:#1b1916}}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></body></html>`;
}
