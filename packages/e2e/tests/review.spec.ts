import { expect, test, type Page } from "../fixtures.js";

async function startSession(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

const check = (page: Page) => page.getByRole("region", { name: /^Check/ });
const option = (page: Page, name: RegExp) => check(page).getByRole("button", { name });

test("a missed check comes due, and Start review opens a session of fresh checks", async ({ page }) => {
  test.setTimeout(60_000);
  const concept = `review${Date.now()}`;
  await startSession(page);
  await send(page, `practise ${concept}`);
  await option(page, /^None/).click();
  await expect(check(page).getByText("Not quite.")).toBeVisible();

  // Tests share a database, so other concepts may be due too: the count beside Memory is at least one.
  await page.goto("/");
  await expect(page.getByTestId("due-count")).toBeVisible();
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const panel = page.getByTestId("memory-screen");
  // With reviews due, the screen opens on the review queue.
  await expect(panel.getByRole("tab", { name: /^Review queue/ })).toHaveAttribute("aria-selected", "true");
  const due = panel.getByTestId("due-review");
  await expect(due.getByText(/^Spaced review · \d+ due$/)).toBeVisible();
  const row = due.getByRole("list", { name: "Concepts due for review" }).getByRole("listitem").filter({ hasText: concept });
  await expect(row).toHaveAttribute("data-reason", "missed");
  await expect(row).toContainText("Missed");
  await expect(row.locator("time")).toHaveText("today");
  // A row unfolds its full detail.
  await row.getByRole("button", { expanded: false }).click();
  await expect(row.getByTestId("peek")).toContainText("Your last answer was wrong");

  await due.getByRole("button", { name: "Start review" }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: /^Review: / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Memory", exact: true })).not.toHaveAttribute("aria-current", "page");
  await expect(page.getByText(/^Let's review /)).toBeVisible();
  // The tutor asks a fresh check, which is graded as any other.
  await expect(check(page).getByText(/A fresh question on .+: how many swaps\?/)).toBeVisible();
  await option(page, /^One/).click();
  await expect(option(page, /^One/)).toHaveAttribute("data-result", "correct");
});

test("the Memory screen fits a phone", async ({ page }) => {
  test.setTimeout(60_000);
  await startSession(page);
  await send(page, `practise narrow${Date.now()}`);
  await option(page, /^None/).click();
  await expect(check(page).getByText("Not quite.")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await page.getByRole("main").getByRole("button", { name: "Toggle Sidebar" }).click();
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const screen = page.getByTestId("memory-screen");
  const due = screen.getByTestId("due-review");
  await expect(due.getByRole("button", { name: "Start review" })).toBeVisible();
  const overflow = (el: HTMLElement | SVGElement) => el.scrollWidth - el.clientWidth;
  expect(await screen.evaluate(overflow)).toBeLessThanOrEqual(0);
  expect(await due.evaluate(overflow)).toBeLessThanOrEqual(0);
  for (const tab of [/^Mastery record/, /^Tutor notes/, /^Courses/]) {
    await screen.getByRole("tab", { name: tab }).click();
    expect(await screen.evaluate(overflow)).toBeLessThanOrEqual(0);
  }
});
