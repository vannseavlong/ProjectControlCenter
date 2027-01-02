import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { parseEnv } from "node:util";

const TOKEN = "ADMIN_OAUTH_REFRESH_TOKEN";
const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets";
/** The same as lsdb asks for, so the sign-in can do what the one from `db:sync` could. */
const SCOPES = [SHEETS_SCOPE, "https://www.googleapis.com/auth/drive.file"];
const REQUEST_TIMEOUT_MS = 30_000;

export interface SignInOptions {
  envFile: string;
  /** Shows Google's page to the owner. */
  open(url: string): void | Promise<void>;
  signal: AbortSignal;
  fetch?: typeof fetch;
}

/**
 * Renews the sheet's Google sign-in in the browser and saves it in `envFile`. Nothing is saved unless the
 * account can open the sheet. Errors are written for the owner, and never contain a token.
 */
export async function signIn({ envFile, open, signal, fetch: request = fetch }: SignInOptions): Promise<void> {
  const env = parseEnv(readFileSync(envFile, "utf8"));
  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing in ${envFile}.`);
    return value;
  };
  const clientId = need("GOOGLE_CLIENT_ID");
  const clientSecret = need("GOOGLE_CLIENT_SECRET");
  const sheetId = need("ADMIN_SHEET_ID");
  // Google only returns to an address that is registered for this client.
  const redirectUri = need("GOOGLE_REDIRECT_URI");
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(redirect.hostname)) {
    throw new Error("GOOGLE_REDIRECT_URI has to be an http address on this computer, such as http://localhost:3000/auth/callback.");
  }

  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");

  const finish = async (code: string): Promise<void> => {
    const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
    const answer = await request("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      signal: timeout(),
    });
    const tokens = (await answer.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; error?: string };
    if (!answer.ok || !tokens.access_token) throw new Error(`Google did not complete the sign-in (${tokens.error ?? answer.status}).`);
    if (!tokens.scope?.split(" ").includes(SHEETS_SCOPE)) {
      throw new Error("Access to Google Sheets was not allowed. Sign in again and leave that box ticked.");
    }
    if (!tokens.refresh_token) throw new Error("Google gave no lasting sign-in. Please try again.");

    const sheet = await request(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=spreadsheetId`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
      signal: timeout(),
    });
    if (sheet.status === 403 || sheet.status === 404) throw new Error("This Google account can't open your sheet. Sign in with the account that owns it.");
    if (!sheet.ok) throw new Error(`Google Sheets did not answer as expected (${sheet.status}). Please try again.`);
    signal.throwIfAborted();
    saveToken(envFile, tokens.refresh_token);
  };

  await new Promise<void>((resolve, reject) => {
    let used = false;
    const end = (error?: unknown) => {
      signal.removeEventListener("abort", onAbort);
      server.close();
      if (error === undefined) resolve();
      else reject(error instanceof Error ? error : new Error(String(error)));
    };
    const onAbort = () => {
      end(signal.reason);
      server.closeAllConnections();
    };
    const server: Server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", redirect);
      const reply = (status: number, text: string) =>
        res
          .writeHead(status, { "content-type": "text/html; charset=utf-8", connection: "close", "cache-control": "no-store", "referrer-policy": "no-referrer" })
          .end(page(text));
      // Anything else on this computer can call this address too. Only Google's answer to this sign-in counts.
      if (url.pathname !== redirect.pathname || url.searchParams.get("state") !== state || used) return void reply(404, "Nothing to see here.");
      used = true;
      const code = url.searchParams.get("code");
      const work = code
        ? finish(code)
        : Promise.reject(new Error(url.searchParams.get("error") === "access_denied" ? "The sign-in was cancelled in the browser." : "Google refused the sign-in."));
      work.then(
        () => {
          reply(200, "You are signed in. Close this tab and go back to Project Control Center.");
          end();
        },
        (err: unknown) => {
          reply(400, "The sign-in did not work. Go back to Project Control Center to see why.");
          end(readable(err));
        },
      );
    });
    server.on("error", (err: NodeJS.ErrnoException) =>
      end(
        err.code === "EADDRINUSE"
          ? new Error(`Another program is using port ${redirect.port || 80}, which the sign-in needs. It may be the portal's dev server. Stop it and try again.`)
          : err,
      ),
    );
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    server.listen(Number(redirect.port || 80), redirect.hostname, () => {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: SCOPES.join(" "),
        access_type: "offline",
        prompt: "consent", // Google gives a lasting sign-in only with this.
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      Promise.resolve()
        .then(() => open(url.href))
        .catch(() => end(new Error("The browser could not be opened.")));
    });
  });
}

/** `fetch` says only "fetch failed" when there is no internet. */
function readable(err: unknown): unknown {
  const offline = err instanceof TypeError || (err instanceof Error && err.name === "TimeoutError");
  return offline ? new Error("Google could not be reached. Check your internet connection and try again.") : err;
}

/** Replaces one line and keeps the rest. Written beside the file first, so a crash can't leave half of it. */
function saveToken(envFile: string, token: string): void {
  if (!/^[\w./~+=-]+$/.test(token)) throw new Error("Google sent a sign-in this app can't save.");
  const line = `${TOKEN}=${token}`;
  const lines = readFileSync(envFile, "utf8").replace(/\n+$/, "").split("\n");
  const isToken = (text: string) => new RegExp(`^\\s*(export\\s+)?${TOKEN}\\s*=`).test(text);
  const at = lines.findIndex(isToken);
  const kept = lines.filter((text, index) => index === at || !isToken(text));
  if (at === -1) kept.push(line);
  else kept[at] = line;
  const next = `${envFile}.new`;
  rmSync(next, { force: true });
  writeFileSync(next, `${kept.join("\n")}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, envFile);
}

const page = (text: string) =>
  `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark"><title>Project Control Center</title><body style="font:17px system-ui;display:grid;place-items:center;height:90vh;margin:0 24px;text-align:center"><p>${text}</p>`;
