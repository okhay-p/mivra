import { expect, test } from "../fixtures.js";

// Settings → Connect Android app (ADR-020): QR code pairing modal encoding { url, token }.
test("Settings opens the Android pairing QR modal, warns on loopback, and updates for a reachable HTTPS URL", async ({ page }) => {
  await page.goto("/");
  const pageToken = await page.locator('meta[name="mivra-token"]').getAttribute("content");
  expect(pageToken).toBeTruthy();

  await page.getByRole("button", { name: "Settings" }).click();
  const panel = page.getByRole("dialog", { name: "Settings" });
  const section = panel.getByRole("region", { name: "Connect Android app" });
  await expect(section).toBeVisible();

  await section.getByRole("button", { name: "Show pairing QR code" }).click();
  const modal = page.getByRole("dialog", { name: "Connect Android app" });
  await expect(modal).toBeVisible();

  // E2E runs on loopback with no MIVRA_ALLOWED_HOSTS, so the modal warns that a phone can't reach it.
  await expect(modal).toContainText("Your phone can't reach this address");
  const qr = modal.getByTestId("android-pairing-qr");
  await expect(qr).toBeVisible();
  const loopbackPath = await qr.locator("path").getAttribute("d");
  expect(loopbackPath).toBeTruthy();

  // Entering a reachable HTTPS URL clears the loopback warning and regenerates the QR code.
  const urlInput = modal.getByLabel("Server URL");
  await urlInput.fill("https://mivra.example.ts.net");
  await expect(modal).not.toContainText("Your phone can't reach this address");
  await expect(qr).toHaveAttribute("aria-label", "QR code to pair Android app with https://mivra.example.ts.net");
  const httpsPath = await qr.locator("path").getAttribute("d");
  expect(httpsPath).toBeTruthy();
  expect(httpsPath).not.toBe(loopbackPath);
});
