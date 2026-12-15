import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectAndroid } from "../src/ConnectAndroid.js";
import { buildPairingPayload, candidatePairingUrls, defaultPairingUrl, isLoopbackHost, normalizePairingUrl, qrSvgPath } from "../src/pairing.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pairing helpers", () => {
  it("detects loopback hostnames", () => {
    for (const host of ["localhost", "LOCALHOST", "app.localhost", "127.0.0.1", "127.0.1.1", "::1", "[::1]", "0.0.0.0", "[::]"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
    for (const host of ["mivra.tail123.ts.net", "100.64.0.1", "192.168.1.10", "example.com", ""]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });

  it("validates and normalizes server URLs", () => {
    expect(normalizePairingUrl("  https://mivra.tail.ts.net/  ")).toEqual({
      ok: true,
      url: "https://mivra.tail.ts.net",
      hostname: "mivra.tail.ts.net",
      protocol: "https:",
    });
    expect(normalizePairingUrl("https://mivra.tail.ts.net:8443/sub/")).toEqual({
      ok: true,
      url: "https://mivra.tail.ts.net:8443/sub",
      hostname: "mivra.tail.ts.net",
      protocol: "https:",
    });
    expect(normalizePairingUrl("").ok).toBe(false);
    expect(normalizePairingUrl("not-a-url").ok).toBe(false);
    expect(normalizePairingUrl("ftp://mivra.tail.ts.net").ok).toBe(false);
    expect(normalizePairingUrl("https://user:pass@mivra.tail.ts.net").ok).toBe(false);
    expect(normalizePairingUrl("https://mivra.tail.ts.net?foo=1").ok).toBe(false);
    expect(normalizePairingUrl("https://mivra.tail.ts.net#hash").ok).toBe(false);
  });

  it("prefers non-loopback HTTPS current origin and configured MIVRA_ALLOWED_HOSTS", () => {
    expect(candidatePairingUrls(["mivra.tail.ts.net", "100.64.0.5", "localhost"], "http://localhost:4096")).toEqual([
      "https://mivra.tail.ts.net",
      "https://100.64.0.5",
    ]);
    expect(defaultPairingUrl(["mivra.tail.ts.net"], "http://localhost:4096")).toBe("https://mivra.tail.ts.net");
    expect(candidatePairingUrls(["mivra.tail.ts.net", "other.ts.net"], "https://mivra.tail.ts.net:8443")).toEqual([
      "https://mivra.tail.ts.net:8443",
      "https://other.ts.net",
    ]);
    // A plain HTTP remote origin must not take precedence over configured HTTPS hosts.
    expect(candidatePairingUrls(["mivra.tail.ts.net"], "http://192.168.1.10:4096")).toEqual(["https://mivra.tail.ts.net"]);
    expect(defaultPairingUrl(["mivra.tail.ts.net"], "http://192.168.1.10:4096")).toBe("https://mivra.tail.ts.net");
    expect(defaultPairingUrl([], "http://localhost:4096")).toBe("http://localhost:4096");
  });

  it("renders a 4-module quiet zone and finder pattern in the SVG path", () => {
    const { size, path } = qrSvgPath(buildPairingPayload("https://mivra.tail.ts.net", "tok"));
    expect(size).toBeGreaterThan(21 + 8);
    // Quiet zone (rows/cols 0..3) has no dark modules; top-left finder pattern starts at (4, 4).
    expect(path).not.toContain("M0 ");
    expect(path).not.toContain("M3 ");
    expect(path).toContain("M4 4h1v1h-1z");
  });

  it("builds the ADR-020 JSON pairing payload", () => {
    expect(JSON.parse(buildPairingPayload("https://mivra.tail.ts.net", "secret-token"))).toEqual({
      url: "https://mivra.tail.ts.net",
      token: "secret-token",
    });
  });
});

describe("ConnectAndroid", () => {
  it("opens the pairing modal, pre-populates MIVRA_ALLOWED_HOSTS, and encodes { url, token } in the QR code", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ allowedHosts: ["mivra.tail.ts.net", "mivra-backup.tail.ts.net"] }));
    const token = "test-pairing-token-123456";

    render(<ConnectAndroid authToken={token} />);

    // QR code is hidden and settings/pairing is not fetched until the learner opens the modal.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("android-pairing-qr")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show pairing QR code" }));

    const dialog = await screen.findByRole("dialog", { name: "Connect Android app" });
    const urlInput = within(dialog).getByLabelText("Server URL") as HTMLInputElement;
    await waitFor(() => expect(urlInput.value).toBe("https://mivra.tail.ts.net"));

    const qrSvg = await within(dialog).findByTestId("android-pairing-qr");
    const expectedFirst = qrSvgPath(buildPairingPayload("https://mivra.tail.ts.net", token));
    expect(qrSvg.querySelector("path")?.getAttribute("d")).toBe(expectedFirst.path);
    // Raw token must never leak into accessible labels or attributes.
    expect(qrSvg.getAttribute("aria-label")).not.toContain(token);
    expect(dialog.textContent).not.toContain(token);

    // Switching to the second allowed host updates both the URL input and QR matrix.
    fireEvent.click(within(dialog).getByRole("button", { name: "https://mivra-backup.tail.ts.net" }));
    expect(urlInput.value).toBe("https://mivra-backup.tail.ts.net");
    const expectedSecond = qrSvgPath(buildPairingPayload("https://mivra-backup.tail.ts.net", token));
    expect(within(dialog).getByTestId("android-pairing-qr").querySelector("path")?.getAttribute("d")).toBe(expectedSecond.path);
  });

  it("warns on loopback URLs, blocks remote plain HTTP, and validates URLs", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ allowedHosts: [] }));

    render(<ConnectAndroid authToken="tok" />);
    fireEvent.click(screen.getByRole("button", { name: "Show pairing QR code" }));

    const dialog = await screen.findByRole("dialog", { name: "Connect Android app" });
    // Default origin in jsdom is localhost, so the loopback warning appears.
    expect(await within(dialog).findByText("Your phone can't reach this address")).toBeTruthy();

    // Remote plain HTTP is blocked and suppresses the QR code (ADR-020 requires HTTPS).
    const urlInput = within(dialog).getByLabelText("Server URL");
    fireEvent.change(urlInput, { target: { value: "http://192.168.1.20:4096" } });
    expect(within(dialog).queryByText("Your phone can't reach this address")).toBeNull();
    expect(within(dialog).getByText("HTTPS is required for remote pairing")).toBeTruthy();
    expect(within(dialog).queryByTestId("android-pairing-qr")).toBeNull();
    expect(dialog.textContent).toContain("Make sure 192.168.1.20 is listed in MIVRA_ALLOWED_HOSTS");

    // Switching to HTTPS generates the QR code.
    fireEvent.change(urlInput, { target: { value: "https://192.168.1.20:4096" } });
    expect(within(dialog).queryByText("HTTPS is required for remote pairing")).toBeNull();
    expect(within(dialog).getByTestId("android-pairing-qr")).toBeTruthy();

    fireEvent.change(urlInput, { target: { value: "not a url" } });
    expect(within(dialog).getByText("Enter a full URL starting with https:// or http://.")).toBeTruthy();
    expect(within(dialog).queryByTestId("android-pairing-qr")).toBeNull();
  });
});
