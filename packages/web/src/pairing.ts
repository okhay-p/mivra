import { encode } from "uqr";

/** Whether a hostname points to the local machine and cannot be reached from a phone on another device. */
export function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!bare) return false;
  if (bare === "localhost" || bare.endsWith(".localhost")) return true;
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1" || bare === "::" || bare === "0.0.0.0") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

export type NormalizedPairingUrl =
  | { ok: true; url: string; hostname: string; protocol: "http:" | "https:" }
  | { ok: false; error: string };

/** Validates and normalizes a server URL entered for Android pairing (ADR-020). */
export function normalizePairingUrl(raw: string): NormalizedPairingUrl {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Enter your Mivra server URL." };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a full URL starting with https:// or http://." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, error: "URL must start with https:// or http://." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "URL must not include a username or password." };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: "URL must not include a query string or fragment." };
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return {
    ok: true,
    url: `${parsed.origin}${pathname}`,
    hostname: parsed.hostname.toLowerCase(),
    protocol: parsed.protocol,
  };
}

function hostToHttpsUrl(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.includes(":") && !trimmed.startsWith("[")) return `https://[${trimmed}]`;
  return `https://${trimmed}`;
}

/**
 * Reachable non-loopback HTTPS candidate URLs for pairing: the current browser origin first (when it is HTTPS and
 * not loopback), followed by `https://<host>` for each non-loopback hostname in `MIVRA_ALLOWED_HOSTS`.
 */
export function candidatePairingUrls(allowedHosts: string[], currentOrigin: string): string[] {
  const candidates: string[] = [];
  const seenHosts = new Set<string>();
  const current = normalizePairingUrl(currentOrigin);
  if (current.ok && !isLoopbackHost(current.hostname) && current.protocol === "https:") {
    candidates.push(current.url);
    seenHosts.add(current.hostname);
  }
  for (const raw of allowedHosts) {
    const host = raw.trim().toLowerCase();
    if (!host || isLoopbackHost(host) || seenHosts.has(host)) continue;
    const candidate = normalizePairingUrl(hostToHttpsUrl(host));
    if (!candidate.ok || seenHosts.has(candidate.hostname)) continue;
    candidates.push(candidate.url);
    seenHosts.add(candidate.hostname);
  }
  return candidates;
}

/** Initial URL for the pairing modal: the first reachable candidate, or the current origin if none are configured. */
export function defaultPairingUrl(allowedHosts: string[], currentOrigin: string): string {
  const candidates = candidatePairingUrls(allowedHosts, currentOrigin);
  if (candidates.length > 0) return candidates[0]!;
  const current = normalizePairingUrl(currentOrigin);
  return current.ok ? current.url : currentOrigin;
}

/** Exact JSON payload encoded into the Android pairing QR code (ADR-020). */
export function buildPairingPayload(url: string, token: string): string {
  return JSON.stringify({ url, token });
}

/** Encodes a string into a QR matrix with a 4-module quiet zone and returns an SVG path for its dark modules. */
export function qrSvgPath(data: string): { size: number; path: string } {
  const qr = encode(data, { ecc: "M", border: 4 });
  const parts: string[] = [];
  for (let y = 0; y < qr.size; y++) {
    const row = qr.data[y]!;
    for (let x = 0; x < qr.size; x++) {
      if (row[x]) parts.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return { size: qr.size, path: parts.join("") };
}
