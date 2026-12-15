import { AlertTriangle, QrCode, Smartphone } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { getPairingSettings, token as pageToken } from "./api.js";
import { buildPairingPayload, candidatePairingUrls, defaultPairingUrl, isLoopbackHost, normalizePairingUrl, qrSvgPath } from "./pairing.js";

/**
 * Settings → Connect Android app (ADR-020): displays a modal with a QR code encoding `{ url, token }`
 * so the native Android thin client can pair without typing the 32-byte auth token.
 * The QR code stays behind a modal click so opening Settings doesn't expose the token to onlookers.
 */
export function ConnectAndroid({ authToken = pageToken }: { authToken?: string }) {
  const [open, setOpen] = useState(false);

  return (
    <section aria-labelledby="settings-android" className="flex flex-col gap-2 px-4 pb-4">
      <h3 id="settings-android" className="font-heading text-base font-medium">Connect Android app</h3>
      <p className="text-muted-foreground text-sm">
        Pair the Mivra Android app with this server by scanning a QR code instead of typing your access token.
      </p>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <QrCode aria-hidden="true" />
          Show pairing QR code
        </Button>
      </div>
      <PairingDialog open={open} onOpenChange={setOpen} authToken={authToken} />
    </section>
  );
}

function PairingDialog({ open, onOpenChange, authToken }: { open: boolean; onOpenChange: (open: boolean) => void; authToken: string }) {
  const currentOrigin = window.location.origin;
  const currentHost = window.location.hostname.toLowerCase();
  const [allowedHosts, setAllowedHosts] = useState<string[] | undefined>();
  const [loadError, setLoadError] = useState<string>();
  const [urlInput, setUrlInput] = useState(() => defaultPairingUrl([], currentOrigin));
  const edited = useRef(false);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    edited.current = false;
    setAllowedHosts(undefined);
    setLoadError(undefined);
    setUrlInput(defaultPairingUrl([], currentOrigin));

    void getPairingSettings().then((result) => {
      if (stale) return;
      if (result.ok) {
        setAllowedHosts(result.value.allowedHosts);
        if (!edited.current) {
          setUrlInput(defaultPairingUrl(result.value.allowedHosts, currentOrigin));
        }
      } else {
        setAllowedHosts([]);
        setLoadError(result.error);
      }
    });

    return () => {
      stale = true;
    };
  }, [open, currentOrigin]);

  const candidates = useMemo(() => candidatePairingUrls(allowedHosts ?? [], currentOrigin), [allowedHosts, currentOrigin]);
  const parsed = useMemo(() => normalizePairingUrl(urlInput), [urlInput]);
  const loopback = parsed.ok && isLoopbackHost(parsed.hostname);
  const plainHttp = parsed.ok && !loopback && parsed.protocol === "http:";
  const allowedSet = useMemo(() => new Set((allowedHosts ?? []).map((h) => h.toLowerCase())), [allowedHosts]);
  const unlistedHost =
    parsed.ok && !loopback && allowedHosts !== undefined && parsed.hostname !== currentHost && !allowedSet.has(parsed.hostname);

  const qr = useMemo(() => {
    if (!parsed.ok || plainHttp || !authToken) return null;
    try {
      return qrSvgPath(buildPairingPayload(parsed.url, authToken));
    } catch {
      return null;
    }
  }, [parsed, plainHttp, authToken]);

  const loading = open && allowedHosts === undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-heading flex items-center gap-2">
            <Smartphone className="size-4" aria-hidden="true" />
            Connect Android app
          </DialogTitle>
          <DialogDescription>
            Open the Mivra Android app and scan this QR code to connect to your server.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          {candidates.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">Reachable addresses</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Reachable server addresses">
                {candidates.map((candidate) => {
                  const selected = parsed.ok && parsed.url === candidate;
                  return (
                    <Button
                      key={candidate}
                      type="button"
                      variant={selected ? "default" : "outline"}
                      size="sm"
                      aria-pressed={selected}
                      className="max-w-full font-mono text-xs"
                      onClick={() => {
                        edited.current = true;
                        setUrlInput(candidate);
                      }}
                    >
                      <span className="truncate">{candidate}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="android-pairing-url">Server URL</Label>
            <Input
              id="android-pairing-url"
              type="url"
              value={urlInput}
              onChange={(e) => {
                edited.current = true;
                setUrlInput(e.target.value);
              }}
              placeholder="https://mivra.your-tailnet.ts.net"
              className="font-mono text-base md:text-xs"
              aria-invalid={!parsed.ok || plainHttp}
            />
            {!parsed.ok && (
              <p className="text-destructive text-xs" role="alert">
                {parsed.error}
              </p>
            )}
            {loadError && (
              <p className="text-muted-foreground text-xs">
                Couldn't load configured <code className="font-mono">MIVRA_ALLOWED_HOSTS</code> ({loadError}). You can still enter your server URL above.
              </p>
            )}
          </div>

          {loopback && (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" aria-hidden="true" />
              <AlertTitle>Your phone can't reach this address</AlertTitle>
              <AlertDescription>
                <p>
                  <code className="font-mono text-xs">{parsed.hostname}</code> only works on this computer. Enter the HTTPS URL your phone can reach
                  (such as your <code className="font-mono text-xs">tailscale serve</code> address) and add its hostname to{" "}
                  <code className="font-mono text-xs">MIVRA_ALLOWED_HOSTS</code>.
                </p>
              </AlertDescription>
            </Alert>
          )}

          {plainHttp && (
            <Alert variant="destructive">
              <AlertTriangle className="size-4" aria-hidden="true" />
              <AlertTitle>HTTPS is required for remote pairing</AlertTitle>
              <AlertDescription>
                <p>
                  Plain HTTP would send your access token unencrypted. Use an HTTPS address (such as <code className="font-mono text-xs">tailscale serve</code>)
                  to generate a pairing QR code.
                </p>
              </AlertDescription>
            </Alert>
          )}

          {unlistedHost && (
            <p className="text-muted-foreground text-xs">
              Make sure <code className="font-mono">{parsed.hostname}</code> is listed in <code className="font-mono">MIVRA_ALLOWED_HOSTS</code> on the server, or Mivra will reject requests from the app.
            </p>
          )}

          <div className="flex flex-col items-center justify-center gap-2">
            {loading ? (
              <Skeleton className="size-56 rounded-lg" aria-label="Loading pairing QR code" />
            ) : !authToken ? (
              <p className="text-destructive text-center text-sm" role="alert">
                No access token is available on this page. Reload Mivra and try again.
              </p>
            ) : qr ? (
              <div className="rounded-lg border bg-white p-3 shadow-xs">
                <svg
                  viewBox={`0 0 ${qr.size} ${qr.size}`}
                  className="size-52"
                  role="img"
                  aria-label={`QR code to pair Android app with ${parsed.ok ? parsed.url : "Mivra"}`}
                  data-testid="android-pairing-qr"
                  shapeRendering="crispEdges"
                >
                  <rect width={qr.size} height={qr.size} fill="#ffffff" />
                  <path d={qr.path} fill="#000000" />
                </svg>
              </div>
            ) : (
              <div className="bg-sunken text-muted-foreground flex size-56 items-center justify-center rounded-lg border p-4 text-center text-sm">
                {plainHttp
                  ? "Use an https:// server URL to generate a pairing QR code."
                  : "Enter a valid https:// server URL to generate a QR code."}
              </div>
            )}
          </div>

          <p className="text-muted-foreground text-xs">
            This QR code contains your Mivra access token. Anyone who scans it can use this Mivra, so keep it private. API keys can still only be changed on the server itself.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
