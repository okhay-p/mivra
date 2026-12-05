import { expect, test } from "../fixtures.js";

// Settings are app-wide and this worker's other tests share the server, so the test resets main & overrides at the end.
test("Settings changes the main model in sync with the composer, and overrides tasks independently", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New session" }).first().click();
  const composerPicker = page.getByRole("button", { name: /^Model: / });
  await expect(composerPicker).toHaveAccessibleName("Model: scripted. Change model");

  await page.getByRole("button", { name: "Settings" }).click();
  const panel = page.getByRole("dialog", { name: "Settings" });
  const mainRow = panel.getByRole("group", { name: "Main model" });
  const lessonRow = panel.getByRole("group", { name: "Lesson generation" });
  const notesRow = panel.getByRole("group", { name: "Reading imported notes" });
  const reviewRow = panel.getByRole("group", { name: "Code reviews" });

  await expect(mainRow.getByRole("button", { name: "Main model: scripted. Change model" })).toBeVisible();
  await expect(lessonRow.getByText("Uses main model")).toBeVisible();
  await expect(lessonRow).toContainText("Follows the main model, now scripted");
  await expect(lessonRow.getByRole("button", { name: "Use main model" })).toHaveCount(0);
  await expect(notesRow).toContainText("Follows the main model, now scripted");
  await expect(reviewRow).toContainText("Follows the main model, now scripted");
  await expect(reviewRow).toContainText("A weaker model grades less reliably.");

  // Changing the main model in Settings updates inherited task rows immediately and syncs the composer picker.
  await mainRow.getByRole("button", { name: "Main model: scripted. Change model" }).click();
  await page.getByRole("option", { name: /E2E: Thinker/ }).click();
  await expect(mainRow.getByRole("button", { name: "Main model: Thinker. Change model" })).toBeVisible();
  await expect(lessonRow).toContainText("Follows the main model, now Thinker");
  await expect(notesRow).toContainText("Follows the main model, now Thinker");
  await expect(reviewRow).toContainText("Follows the main model, now Thinker");

  // The Close button, not Escape: on a fast runner an Escape can reach the model list while it's still closing.
  await expect(page.getByRole("option")).toHaveCount(0);
  await panel.getByRole("button", { name: "Close" }).click();
  await expect(panel).toBeHidden();
  await expect(composerPicker).toHaveAccessibleName("Model: Thinker. Change model");

  // Changing the main model back in the composer syncs Settings too.
  await composerPicker.click();
  await page.getByRole("combobox", { name: "Choose a model" }).fill("scripted");
  await page.getByRole("option", { name: /mivra:scripted/ }).click();
  await expect(composerPicker).toHaveAccessibleName("Model: scripted. Change model");

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(mainRow.getByRole("button", { name: "Main model: scripted. Change model" })).toBeVisible();
  await expect(lessonRow).toContainText("Follows the main model, now scripted");

  // Giving a task its own model leaves the main model untouched and survives a reload.
  await lessonRow.getByRole("button", { name: "Lesson model: scripted. Change model" }).click();
  await page.getByRole("option", { name: /E2E: Thinker/ }).click();
  await expect(lessonRow.getByText("Own model")).toBeVisible();
  await lessonRow.getByRole("button", { name: /^Lesson model reasoning effort/ }).click();
  // Only the efforts this model supports are offered.
  await expect(page.getByRole("menuitemradio")).toHaveText(["Default (Medium)", "Low", "Medium", "High"]);
  await page.getByRole("menuitemradio", { name: "Low" }).click();
  await expect(lessonRow.getByRole("button", { name: "Lesson model reasoning effort: Low. Change effort" })).toBeVisible();

  // The override survives a reload, and the main picker is unchanged.
  await page.reload();
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("button", { name: /^Model: / })).toHaveAccessibleName("Model: scripted. Change model");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(lessonRow.getByRole("button", { name: "Lesson model: Thinker. Change model" })).toBeVisible();
  await expect(lessonRow.getByRole("button", { name: "Lesson model reasoning effort: Low. Change effort" })).toBeVisible();

  await lessonRow.getByRole("button", { name: "Use main model" }).click();
  await expect(lessonRow.getByText("Uses main model")).toBeVisible();
  await expect(lessonRow.getByRole("button", { name: "Lesson model: scripted. Change model" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});
