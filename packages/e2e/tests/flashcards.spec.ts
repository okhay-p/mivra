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

test("a flashcard deck flips, takes a self-rating and keeps it after reload", async ({ page }) => {
  await startSession(page);
  const prompt = `flashcards ${Date.now()}`;
  await send(page, prompt);
  const deck = page.getByTestId("flashcard-deck");
  await expect(page.getByText("Flip through them.")).toBeVisible();
  const card = deck.getByTestId("flashcard");
  await expect(card).toHaveAttribute("aria-pressed", "false");
  await card.click();
  await expect(card).toHaveAttribute("aria-pressed", "true");
  await deck.getByRole("button", { name: "Good" }).click();
  await expect(deck.getByText("1 of 2 rated")).toBeVisible();
  await expect(deck.getByTestId("flashcard-position")).toContainText("Card 2 of 2");

  await page.reload();
  await page.getByRole("button", { name: prompt }).click();
  const reloaded = page.getByTestId("flashcard-deck");
  await expect(reloaded.getByText("1 of 2 rated")).toBeVisible();
  await expect(reloaded.getByTestId("flashcard-schedule")).toHaveText("Rated Good · Next review in 1 day");
});

test("a missed concept with a weak prerequisite recommends drilling the prerequisite first", async ({ page }) => {
  test.setTimeout(60_000);
  const stamp = Date.now();
  const concept = `closures${stamp}`;
  const prerequisite = `scope${stamp}`;
  await startSession(page);
  await send(page, `prereq ${concept} ${prerequisite}`);
  await option(page, /^None/).click();
  await expect(check(page).getByText("Not quite.")).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: "Memory", exact: true }).click();
  const panel = page.getByTestId("memory-screen");
  await panel.getByRole("tab", { name: /^Review queue/ }).click();
  const recommendation = panel.getByTestId("prerequisite-recommendation").filter({ hasText: concept });
  await expect(recommendation).toContainText(`Missed ${concept}; prerequisite ${prerequisite} is not practised yet`);
  await recommendation.getByRole("button", { name: `Drill prerequisite ${prerequisite}` }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole("heading", { level: 1, name: /^Drill: / })).toBeVisible();
  await expect(check(page).getByText(`A drill question on ${prerequisite}: how many swaps?`)).toBeVisible();
});
