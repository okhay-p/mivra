import { expect, test, type Locator, type Page } from "../fixtures.js";

async function startSession(page: Page) {
  await page.goto("/");
  // The first match is the sidebar's action; sessions from earlier tests can share its name.
  await page.getByRole("button", { name: "New session" }).first().click();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
}

async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "Message" }).fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

/** A prompt that runs the "teach" script and names its session uniquely, since tests share a database. */
const teachPrompt = () => `teach me ${Date.now()}`;

const trace = (page: Page) => page.getByRole("region", { name: /Algorithm trace/ });
const check = (page: Page) => page.getByRole("region", { name: /^Check/ });
const option = (page: Page, name: RegExp) => check(page).getByRole("button", { name });
const cells = (page: Page) => trace(page).getByTestId("trace-cell");
/** Each cell's value, without the small index label inside it. */
const expectCells = (page: Page, values: string[]) =>
  expect
    .poll(() => cells(page).evaluateAll((all) => all.map((cell) => cell.firstChild?.textContent)))
    .toEqual(values);

test.describe("set diagram", () => {
  const diagram = (page: Page) => page.getByRole("region", { name: /Set diagram/ });
  const highlighted = (page: Page) =>
    diagram(page).locator('[data-testid="set-region"]:not([data-tone="none"])').evaluateAll((all) => all.map((g) => `${g.getAttribute("data-mask")}:${g.getAttribute("data-tone")}`));

  const contents = (page: Page, mask: number) => diagram(page).locator(`[data-testid="set-elements"][data-mask="${mask}"]`);
  const drawnWidth = (page: Page) => diagram(page).getByTestId("set-diagram").evaluate((root) => root.getBoundingClientRect().width);

  /** Every region whose contents reach outside its exact shape, by the browser's own hit test all around their edge. */
  const spilled = (page: Page) =>
    diagram(page).evaluate((root) => {
      const ctm = root.querySelector("svg")!.getScreenCTM()!.inverse();
      return [...root.querySelectorAll('[data-testid="set-elements"] > span')].flatMap((chip) => {
        const mask = chip.parentElement!.getAttribute("data-mask");
        const shape = root.querySelector(`[data-testid="set-region"][data-mask="${mask}"] path`) as SVGPathElement;
        const box = chip.getBoundingClientRect();
        const edge: [number, number][] = [];
        for (let t = 0; t <= 1; t += 0.05) {
          const [x, y] = [box.left + t * box.width, box.top + t * box.height];
          edge.push([x, box.top], [x, box.bottom], [box.left, y], [box.right, y]);
        }
        return edge.every(([x, y]) => shape.isPointInFill(new DOMPoint(x, y).matrixTransform(ctm))) ? [] : [`${mask}: ${chip.textContent} (${box.width}x${box.height})`];
      });
    });

  async function showAt320(page: Page, prompt: string) {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/");
    await page.getByRole("main").getByRole("button", { name: "Toggle Sidebar" }).click();
    await page.locator('[data-mobile="true"]').getByRole("button", { name: "New session" }).first().click();
    await send(page, prompt);
    await expect(diagram(page)).toBeVisible();
  }

  test("each step highlights its own region, drawn as its exact shape", async ({ page }) => {
    // Nine steps and a hit test of the whole drawing take about 8 seconds on an idle machine.
    test.setTimeout(60_000);
    await startSession(page);
    await send(page, `venn ${Date.now()}`);
    await expect(page.getByText("Step through the diagram.")).toBeVisible();
    await expect(diagram(page).getByTestId("set-circle")).toHaveCount(3);
    await expect(diagram(page).getByTestId("set-region")).toHaveCount(8);

    // a=1, b=2, c=4, in the order the script's steps go through them.
    for (const mask of [1, 2, 4, 3, 5, 6, 7, 0]) {
      await expect.poll(() => highlighted(page)).toEqual([`${mask}:active`]);
      await diagram(page).getByRole("button", { name: "Next" }).click();
    }
    await expect.poll(() => highlighted(page)).toEqual(["3:active", "7:done", "0:muted"]);
    await expect(diagram(page).getByTestId("set-key")).toContainText("Ruled out: outside");

    // The browser's own hit test: every point away from an edge is in the one region its circles say it is.
    const wrong = await diagram(page).evaluate((root) => {
      const circles = [...root.querySelectorAll('[data-testid="set-circle"]')].map((c) => ({
        x: Number(c.getAttribute("cx")),
        y: Number(c.getAttribute("cy")),
        r: Number(c.getAttribute("r")),
      }));
      const shapes = [...root.querySelectorAll('[data-testid="set-region"]')].map((g) => ({
        mask: Number(g.getAttribute("data-mask")),
        path: g.querySelector('[data-testid="set-region-shape"]') as SVGPathElement,
      }));
      const misses: string[] = [];
      let checked = 0;
      for (let x = 4; x < 378; x += 3) {
        for (let y = 4; y < 408; y += 3) {
          const distances = circles.map((c) => Math.hypot(x - c.x, y - c.y) - c.r);
          if (distances.some((d) => Math.abs(d) < 1)) continue;
          const expected = distances.reduce((mask, d, i) => (d < 0 ? mask | (1 << i) : mask), 0);
          checked++;
          const hits = shapes.filter((s) => s.path.isPointInFill(new DOMPoint(x, y))).map((s) => s.mask);
          if (hits.length !== 1 || hits[0] !== expected) misses.push(`${x},${y}: ${hits.join("/")} not ${expected}`);
        }
      }
      return { checked, misses: misses.slice(0, 5) };
    });
    expect(wrong.checked).toBeGreaterThan(10_000);
    expect(wrong.misses).toEqual([]);
  });

  test("fits at 320px, with every region's contents inside its region", async ({ page }) => {
    await showAt320(page, `venn ${Date.now()}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(diagram(page).locator(".katex").first()).toBeVisible();

    expect(await spilled(page)).toEqual([]);
  });

  test("too many elements leave a marker that fits, with the list below the diagram", async ({ page }) => {
    await showAt320(page, `crowdedsets ${Date.now()}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(contents(page, 7)).toHaveText(/n = 30 ↓|^↓$/);
    await expect(contents(page, 6)).toHaveText(/n = 40 ↓|^↓$/);
    await expect(diagram(page).getByTestId("set-overflow")).toContainText("229");
    await expect(diagram(page).getByTestId("set-overflow")).toContainText("n = 40");
    expect(await spilled(page)).toEqual([]);
  });

  test("contents never cross out of their region, whatever their shape", async ({ page }) => {
    await showAt320(page, `spillsets ${Date.now()}`);
    expect(await drawnWidth(page)).toBeGreaterThan(200);
    // A count of a million, a block that wraps too tall, and a formula that would scroll.
    await expect(contents(page, 3)).toHaveText("↓");
    await expect(contents(page, 1)).toHaveText(/n = 1 ↓|^↓$/);
    await expect(contents(page, 6)).toHaveText(/n = 1 ↓|^↓$/);
    const list = diagram(page).getByTestId("set-overflow");
    await expect(list).toContainText("n = 1000000");
    await expect(list).toContainText("a b c d e f g h i j k l");
    await expect(list.locator(".font-mono .katex")).toBeVisible();
    expect(await spilled(page)).toEqual([]);

    await page.setViewportSize({ width: 1100, height: 800 });
    await expect.poll(() => spilled(page)).toEqual([]);
  });

  test("shows small examples in place when there's room, and re-measures on resize", async ({ page }) => {
    await startSession(page);
    await send(page, `smallsets ${Date.now()}`);
    await expect(diagram(page).getByTestId("set-diagram")).toBeVisible();
    await expect(contents(page, 3)).toHaveText("4, 5, 6");
    await expect(diagram(page).getByTestId("set-overflow")).toHaveCount(0);
    expect(await spilled(page)).toEqual([]);

    await page.setViewportSize({ width: 320, height: 800 });
    await expect(contents(page, 3)).toHaveText("↓");
    await expect(diagram(page).getByTestId("set-overflow")).toContainText("4, 5, 6");
    expect(await spilled(page)).toEqual([]);

    await page.setViewportSize({ width: 1100, height: 800 });
    await expect(contents(page, 3)).toHaveText("4, 5, 6");
    await expect(diagram(page).getByTestId("set-overflow")).toHaveCount(0);
  });

  for (const [sets, script] of [[1, "oneset"], [2, "twosets"]] as const) {
    test(`contents stay inside their regions with ${sets} set(s) at 320px and 1100px`, async ({ page }) => {
      await startSession(page);
      await send(page, `${script} ${Date.now()}`);
      await expect(diagram(page).getByTestId("set-circle")).toHaveCount(sets);
      for (const width of [320, 1100]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(diagram(page).getByTestId("set-diagram")).toBeVisible();
        await expect.poll(() => spilled(page)).toEqual([]);
      }
    });
  }
});

test.describe("learning flow", () => {
  test("teaches, grades a wrong answer, keeps it after reload and tells the tutor", async ({ page }) => {
    await startSession(page);
    const prompt = teachPrompt();
    await send(page, prompt);
    await expect(page.getByText("Step through it, then answer the check.")).toBeVisible();

    // Values persist until replaced; pointers, ranges and variables belong to their own step.
    await expect(cells(page).first()).toContainText("3");
    await expect(trace(page).getByTestId("trace-range")).toBeVisible();
    await expect(trace(page).getByTestId("trace-pointer")).toHaveCSS("grid-column-start", "1");
    await expect(trace(page).getByText("swaps", { exact: true })).toBeVisible();

    const next = trace(page).getByRole("button", { name: "Next" });
    await next.focus();
    await page.keyboard.press("Enter");
    await expect(trace(page).getByText("Swap them.")).toBeVisible();
    await expectCells(page, ["1", "3", "2"]);
    await expect(trace(page).getByTestId("trace-range")).toHaveCount(0);
    await expect(trace(page).getByTestId("trace-pointer")).toHaveCount(0);
    await expect(trace(page).getByText("swaps", { exact: true })).toHaveCount(0);

    await page.keyboard.press("Enter");
    await expect(trace(page).getByText("Move on.")).toBeVisible();
    await expect(trace(page).getByTestId("step-counter")).toHaveText("Step 3 of 3");
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await expect(next).toBeFocused();
    await expectCells(page, ["1", "3", "2"]);
    await expect(trace(page).getByTestId("trace-pointer")).toHaveCSS("grid-column-start", "2");

    await trace(page).getByRole("button", { name: "Prev" }).click();
    await trace(page).getByRole("button", { name: "Prev" }).click();
    await expect(trace(page).getByText("Compare the first two.")).toBeVisible();
    await expectCells(page, ["3", "1", "2"]);

    await option(page, /^None/).click();
    await expect(check(page).getByText("Not quite.")).toBeVisible();
    await expect(option(page, /^None/)).toHaveAttribute("data-result", "incorrect");
    await expect(option(page, /^One/)).toHaveAttribute("data-result", "correct");
    await expect(check(page).getByText("SECRET-EXPLANATION")).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: prompt }).click();
    await expect(check(page).getByText("Not quite.")).toBeVisible();
    await expect(option(page, /^Two/)).toBeDisabled();

    await send(page, "what did I get?");
    await expect(page.getByText("The server says the answer was: incorrect.")).toBeVisible();
  });

  test("a new session knows what was practised in an earlier one", async ({ page }) => {
    const concept = `concept${Date.now()}`;
    await startSession(page);
    await send(page, `recall ${concept}`);
    await expect(page.getByText("Record: nothing.")).toBeVisible();

    await startSession(page);
    await send(page, `practise ${concept}`);
    await option(page, /^None/).click();
    await expect(check(page).getByText("Not quite.")).toBeVisible();

    await startSession(page);
    await send(page, `recall ${concept}`);
    await expect(page.getByText("Record: 1 answered, 0 right, last incorrect.")).toBeVisible();
  });

  test("a memory reaches new sessions, and can be edited and deleted from the panel", async ({ page }) => {
    // Six page loads and three replies, which is most of the default 30 seconds on a busy machine.
    test.setTimeout(90_000);
    const topic = `topic${Date.now()}`;
    const edited = `edited${Date.now()}`;
    await startSession(page);
    await send(page, `note ${topic}`);
    await expect(page.getByText("Noted.")).toBeVisible();

    await startSession(page);
    await send(page, `known ${topic}`);
    await expect(page.getByText("Yes, I know that.")).toBeVisible();

    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await expect(page.getByRole("button", { name: "Memory", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Memory");
    const panel = page.getByTestId("memory-screen");
    await panel.getByRole("tab", { name: /^Tutor notes/ }).click();
    const entry = panel.getByRole("listitem").filter({ hasText: topic });
    await expect(entry).toContainText("From chat");
    await entry.getByRole("button", { name: "Edit" }).click();
    await panel.getByRole("textbox", { name: "Memory text" }).fill(`Wants to learn ${edited}`);
    await panel.getByRole("button", { name: "Save" }).click();
    const editedEntry = panel.getByRole("listitem").filter({ hasText: edited });
    await expect(editedEntry).toBeVisible();

    await startSession(page);
    await send(page, `known ${edited}`);
    await expect(page.getByText("Yes, I know that.")).toBeVisible();

    await page.getByRole("button", { name: "Memory", exact: true }).click();
    await panel.getByRole("tab", { name: /^Tutor notes/ }).click();
    await editedEntry.getByRole("button", { name: "Delete" }).click();
    await editedEntry.getByRole("button", { name: "Yes, delete" }).click();
    await expect(editedEntry).toHaveCount(0);

    await startSession(page);
    await send(page, `known ${edited}`);
    await expect(page.getByText("No, I don't know that.")).toBeVisible();
  });

  test("never sends the answer key before the learner answers", async ({ page }) => {
    await startSession(page);
    const prompt = teachPrompt();
    const reply = page.waitForResponse((r) => r.url().endsWith("/chat"));
    await send(page, prompt);
    const stream = await (await reply).text();
    await expect(option(page, /^None/)).toBeEnabled();

    const reload = page.waitForResponse((r) => r.url().endsWith("/messages"));
    await page.reload();
    await page.getByRole("button", { name: prompt }).click();
    const stored = await (await reload).text();
    await expect(check(page)).toBeVisible();

    for (const body of [stream, stored, await page.content()]) {
      expect(body).not.toContain("SECRET");
      expect(body).not.toContain("correctOptionIndex");
    }
  });

  test("a check can't be answered until its reply finishes", async ({ page, request }) => {
    await startSession(page);
    await send(page, "slow please");
    await expect(check(page).getByText("Answer once the reply finishes.")).toBeVisible();
    await expect(option(page, /^One/)).toBeDisabled();

    await request.post("/e2e/release");
    await expect(page.getByText("Take your time.")).toBeVisible();
    await expect(option(page, /^One/)).toBeEnabled();
    await option(page, /^One/).click();
    await expect(check(page).getByText("Correct!")).toBeVisible();
  });

  test("a truth table steps with persistent cells, and a wide table scrolls in its own box at 320px", async ({ page }) => {
    await startSession(page);
    await send(page, `truthtable ${Date.now()}`);
    await expect(page.getByText("Step through the table.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 });

    const table = page.getByRole("region", { name: /^Truth table.*Table$/ });
    const cells = table.getByTestId("table-cell");
    const texts = () => cells.evaluateAll((all) => all.map((cell) => cell.textContent));
    // p, q and the result column, row by row.
    await expect.poll(texts).toEqual(["T", "T", "T", "T", "F", "", "F", "T", "", "F", "F", ""]);
    await expect(table.getByRole("columnheader")).toHaveCount(3);
    await expect(cells.nth(0)).toHaveAttribute("data-tone", "active");
    await expect(table.locator(".katex").first()).toBeVisible();
    // A formula in hidden text would otherwise be a scroller, and so a tab stop nobody can see.
    expect(await table.locator("caption .katex").evaluate((e) => getComputedStyle(e).overflowX)).toBe("visible");

    const next = table.getByRole("button", { name: "Next" });
    await next.click();
    await expect(table.getByText("One input is false.")).toBeVisible();
    await expect.poll(texts).toEqual(["T", "T", "T", "T", "F", "F", "F", "T", "", "F", "F", ""]);
    // The first step's highlight has gone; its cell hasn't.
    await expect(cells.nth(0)).not.toHaveAttribute("data-tone");
    await expect(cells.nth(3)).toHaveAttribute("data-tone", "active");

    // Stepping to the end keeps the keyboard's place.
    await next.click();
    await expect(next).toHaveAttribute("aria-disabled", "true");
    await expect(next).toBeFocused();
    await expect.poll(texts).toEqual(["T", "T", "T", "T", "F", "F", "F", "T", "F", "F", "F", "F"]);
    await page.keyboard.press("ArrowLeft");
    await expect(table.getByText("One input is false.")).toBeVisible();

    const wide = page.getByRole("region", { name: /wide relation matrix/ });
    await wide.scrollIntoViewIfNeeded();
    await expect(wide.getByRole("rowheader")).toHaveCount(2);
    const fit = await wide.getByTestId("table-scroll").evaluate((box) => ({
      overflows: box.scrollWidth > box.clientWidth,
      right: box.getBoundingClientRect().right,
      page: document.documentElement.scrollWidth,
    }));
    expect(fit.overflows).toBe(true);
    expect(fit.right).toBeLessThanOrEqual(320);
    expect(fit.page).toBeLessThanOrEqual(320);
  });

  test("a formula too wide for a phone scrolls with the arrow keys, without stepping or losing focus", async ({ page }) => {
    await startSession(page);
    await send(page, `wideproof ${Date.now()}`);
    await expect(page.getByText("Scroll the long one.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 });

    const worked = page.getByRole("region", { name: /Worked steps$/ });
    const steps = worked.getByTestId("worked-step");
    await worked.getByRole("button", { name: "Next" }).click();
    await expect(steps).toHaveCount(2);

    // Only the boxes that overflow are tab stops: the title and the long statement.
    await expect(worked.getByRole("group", { name: /scrolls sideways/ })).toHaveCount(2);
    await expect(worked.getByRole("heading").getByRole("group")).toHaveCount(1);
    await expect(steps.nth(0).getByRole("group")).toHaveCount(0);
    const box = steps.nth(1).getByRole("group", { name: /scrolls sideways/ });
    await expect(box).toHaveCount(1);
    const fit = await box.evaluate((e) => ({ scrolls: e.scrollWidth > e.clientWidth, right: e.getBoundingClientRect().right, page: document.documentElement.scrollWidth }));
    expect(fit.scrolls).toBe(true);
    expect(fit.right).toBeLessThanOrEqual(320);
    expect(fit.page).toBeLessThanOrEqual(320);

    const scrollLeft = () => box.evaluate((e) => e.scrollLeft);
    await box.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(scrollLeft).toBeGreaterThan(0);
    await expect(steps).toHaveCount(2);
    await expect(box).toBeFocused();
    const scrolled = await scrollLeft();
    await page.keyboard.press("ArrowLeft");
    await expect.poll(scrollLeft).toBeLessThan(scrolled);
    await expect(steps).toHaveCount(2);
    await expect(box).toBeFocused();

    // Away from the formula, the arrow keys still step.
    await worked.focus();
    await page.keyboard.press("ArrowRight");
    await expect(steps).toHaveCount(3);
    await page.keyboard.press("ArrowLeft");
    await expect(steps).toHaveCount(2);

    // A formula in a table's explanation behaves the same, and gains its tab stop when its step arrives.
    const table = page.getByRole("region", { name: /^Same words.*Table$/ });
    await expect(table.getByRole("group", { name: /Formula/ })).toHaveCount(0);
    await table.getByRole("button", { name: "Next" }).click();
    await table.getByRole("button", { name: "Next" }).click();
    const tableBox = table.getByRole("group", { name: /Formula/ });
    await tableBox.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => tableBox.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
    await expect(table.getByTestId("step-counter")).toHaveText("Step 3 of 3");
  });

  test("a formula title too wide for a phone stays in its card and scrolls all the way", async ({ page }) => {
    await startSession(page);
    await send(page, `wideproof ${Date.now()}`);
    await expect(page.getByText("Scroll the long one.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 });

    for (const name of [/Worked steps$/, /^(?!Same words).*Table$/]) {
      const card = page.getByRole("region", { name });
      const title = card.getByRole("heading").getByTestId("step-scroll");
      await expect(title).toHaveRole("group");
      const fit = await title.evaluate((box) => {
        const bounds = box.getBoundingClientRect();
        const outer = box.closest('[data-slot="card"]')!.getBoundingClientRect();
        const distance = box.scrollWidth - box.clientWidth;
        box.scrollLeft = distance;
        const end = box.querySelector(".katex")!.getBoundingClientRect().right;
        return { left: bounds.left, right: bounds.right, cardLeft: outer.left, cardRight: outer.right, distance, end, page: document.documentElement.scrollWidth };
      });
      expect(fit.left).toBeGreaterThanOrEqual(fit.cardLeft);
      expect(fit.right).toBeLessThanOrEqual(fit.cardRight);
      expect(fit.page).toBeLessThanOrEqual(320);
      // Well past a rounding error, and enough to bring the end of the formula into the box.
      expect(fit.distance).toBeGreaterThan(50);
      expect(fit.end).toBeLessThanOrEqual(fit.right + 1);
    }
  });

  test("a trace's long formulas scroll in their own boxes, whose arrow keys don't step", async ({ page }) => {
    await startSession(page);
    await send(page, `widetrace ${Date.now()}`);
    await expect(page.getByText("Scroll the long trace.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 });

    const title = trace(page).getByRole("heading").getByTestId("step-scroll");
    await expect(title).toHaveRole("group");
    const explanation = trace(page).getByTestId("trace-status").getByTestId("step-scroll");
    await expect(explanation).toHaveAttribute("tabindex", "0");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await explanation.focus();
    await page.keyboard.press("ArrowRight");
    await expect(trace(page).getByTestId("step-counter")).toHaveText("Step 1 of 2");
    await expect.poll(() => explanation.evaluate((box) => box.scrollLeft)).toBeGreaterThan(0);

    await trace(page).focus();
    await page.keyboard.press("ArrowRight");
    await expect(trace(page).getByTestId("step-counter")).toHaveText("Step 2 of 2");
  });

  test("a formula box keeps focus when it stops overflowing, and leaves no stray stop behind", async ({ page }) => {
    await startSession(page);
    await send(page, `wideproof ${Date.now()}`);
    await expect(page.getByText("Scroll the long one.")).toBeVisible();
    await page.setViewportSize({ width: 320, height: 800 });

    const worked = page.getByRole("region", { name: /Worked steps$/ });
    const title = worked.getByRole("heading").getByTestId("step-scroll");
    await expect(title).toHaveAttribute("tabindex", "0");
    await title.focus();

    await page.setViewportSize({ width: 1280, height: 800 });
    // No longer named as something that scrolls, but the keyboard is still here.
    await expect(title).not.toHaveAttribute("role");
    await expect(title).not.toHaveAttribute("aria-label");
    await expect(title).toBeFocused();
    await expect(title).toHaveAttribute("tabindex", "-1");

    // The window losing focus isn't the keyboard leaving: the box is still active, so it has to stay focusable.
    await title.evaluate((box) => box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    await expect(title).toHaveAttribute("tabindex", "-1");

    await page.keyboard.press("Tab");
    await expect(worked.getByRole("button", { name: "Prev" })).toBeFocused();
    await expect(title).not.toHaveAttribute("tabindex");
    await page.keyboard.press("Shift+Tab");
    await expect(worked).toBeFocused();

    // Clicking a formula that fits leaves the card focused, so its arrow keys still step.
    await title.click();
    await expect(worked).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(worked.getByTestId("worked-step")).toHaveCount(2);

    await page.setViewportSize({ width: 320, height: 800 });
    await expect(title).toHaveRole("group");
    await expect(title).toHaveAttribute("tabindex", "0");
  });

  test("the active tone is neutral and stands apart from muted, in both themes", async ({ page }) => {
    await startSession(page);
    await send(page, `truthtable ${Date.now()}`);
    await expect(page.getByText("Step through the table.")).toBeVisible();
    const cell = page.getByRole("region", { name: /^Truth table.*Table$/ }).locator('[data-tone="active"]').first();
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
      const look = await cell.evaluate((e) => {
        const probe = document.createElement("div");
        document.body.append(probe);
        const resolve = (token: string) => {
          probe.style.color = `var(--${token})`;
          return getComputedStyle(probe).color;
        };
        const tokens = { foreground: resolve("foreground"), primary: resolve("primary"), accent: resolve("accent") };
        probe.remove();
        const style = getComputedStyle(e);
        return { ...tokens, background: style.backgroundColor, shadow: style.boxShadow };
      });
      expect(look.background).not.toBe(look.accent);
      expect(look.shadow).not.toContain(look.primary);
      expect(look.shadow).toContain(look.foreground);
    }
  });

  test("a trace's active range and cell are neutral too, in both themes", async ({ page }) => {
    await startSession(page);
    await send(page, teachPrompt());
    await expect(page.getByText("Step through it, then answer the check.")).toBeVisible();
    for (const dark of [false, true]) {
      await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
      for (const element of [trace(page).getByTestId("trace-range"), cells(page).first()]) {
        const look = await element.evaluate((e) => {
          const probe = document.createElement("div");
          document.body.append(probe);
          const resolve = (token: string) => {
            probe.style.color = `var(--${token})`;
            return getComputedStyle(probe).color;
          };
          const tokens = { foreground: resolve("foreground"), primary: resolve("primary"), accent: resolve("accent") };
          probe.remove();
          const style = getComputedStyle(e);
          return { ...tokens, background: style.backgroundColor, shadow: style.boxShadow, border: style.borderColor };
        });
        expect(look.background).not.toBe(look.accent);
        expect(look.border).not.toBe(look.primary);
        expect(look.shadow).not.toContain(look.primary);
        expect(look.shadow).toContain(look.foreground);
      }
    }
  });

  test.describe("a trace with code", () => {
    const pane = (page: Page) => trace(page).getByRole("region", { name: /^Code, Python/ });
    const highlighted = (page: Page) =>
      expect.poll(() => pane(page).getByTestId("code-line").evaluateAll((all) => all.flatMap((line, i) => (line.getAttribute("aria-current") === "true" ? [i + 1] : []))));
    const counter = (page: Page) => trace(page).getByTestId("step-counter");
    const box = (locator: Locator) => locator.evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);

    test("highlights each step's lines by button, Play and keyboard, beside the values on a wide screen", async ({ page }) => {
      await startSession(page);
      await send(page, `codetrace ${Date.now()}`);
      await expect(page.getByText("Follow the code.")).toBeVisible();
      await expect(pane(page).getByTestId("code-line")).toHaveCount(11);
      await expect(pane(page).getByTestId("code-line").first()).toHaveText("1def binary_search(a, target):");
      await highlighted(page).toEqual([2]);

      // Beside the values: the pane on the left, the cells to its right, starting at the same height.
      const [code, cell] = [await box(trace(page).getByTestId("code-pane")), await box(cells(page).first())];
      expect(code.right).toBeLessThan(cell.left);
      expect(cell.top).toBeLessThan(code.bottom);

      await trace(page).getByRole("button", { name: "Next" }).click();
      await highlighted(page).toEqual([4]);
      await expect(trace(page).getByTestId("trace-status")).toContainText("Code line 4: mid = (lo + hi) // 2");

      await trace(page).focus();
      await page.keyboard.press("ArrowRight");
      await expect(counter(page)).toHaveText("Step 3 of 5");
      await highlighted(page).toEqual([7, 8]);
      await page.keyboard.press("ArrowRight");
      // A step without lines keeps the code on show with nothing highlighted.
      await highlighted(page).toEqual([]);
      await expect(pane(page).getByTestId("code-line")).toHaveCount(11);
      await page.keyboard.press("ArrowLeft");
      await highlighted(page).toEqual([7, 8]);

      await trace(page).getByRole("button", { name: "Prev" }).click();
      await trace(page).getByRole("button", { name: "Prev" }).click();
      await highlighted(page).toEqual([2]);
      await trace(page).getByRole("button", { name: "Play" }).click();
      await expect(counter(page)).toHaveText("Step 2 of 5");
      await highlighted(page).toEqual([4]);
      await expect(counter(page)).toHaveText("Step 5 of 5", { timeout: 10_000 });
      await highlighted(page).toEqual([5, 6]);
      await expect(trace(page).getByRole("button", { name: "Play" })).toBeVisible();
    });

    test("stacks above the values at 320px, with long lines scrolling inside the pane", async ({ page }) => {
      await startSession(page);
      await send(page, `codetrace ${Date.now()}`);
      await expect(page.getByText("Follow the code.")).toBeVisible();
      await page.setViewportSize({ width: 320, height: 800 });

      const scroller = trace(page).getByTestId("code-scroll");
      await expect(scroller).toHaveAttribute("tabindex", "0");
      await expect(scroller).toHaveAccessibleName("Code, Python, scrolls sideways");
      const [code, cell, card] = [await box(trace(page).getByTestId("code-pane")), await box(cells(page).first()), await box(trace(page))];
      expect(code.bottom).toBeLessThanOrEqual(cell.top);
      expect(code.right).toBeLessThanOrEqual(card.right);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

      // The pane's arrow keys scroll it; the card's still step.
      await scroller.focus();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => scroller.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
      await expect(counter(page)).toHaveText("Step 1 of 5");
      await trace(page).focus();
      await page.keyboard.press("ArrowRight");
      await expect(counter(page)).toHaveText("Step 2 of 5");
      await highlighted(page).toEqual([4]);
    });

    test("marks the current line with neutral tokens, not amber, in both themes", async ({ page }) => {
      await startSession(page);
      await send(page, `codetrace ${Date.now()}`);
      await expect(page.getByText("Follow the code.")).toBeVisible();
      const line = pane(page).locator('[aria-current="true"]');
      for (const dark of [false, true]) {
        await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
        const look = await line.evaluate((e) => {
          const probe = document.createElement("div");
          document.body.append(probe);
          const resolve = (token: string) => {
            probe.style.color = `var(--${token})`;
            return getComputedStyle(probe).color;
          };
          const tokens = { foreground: resolve("foreground"), primary: resolve("primary"), accent: resolve("accent") };
          probe.remove();
          const style = getComputedStyle(e);
          return { ...tokens, background: style.backgroundColor, border: style.borderLeftColor };
        });
        expect(look.background).not.toBe(look.accent);
        expect(look.background).not.toBe(look.primary);
        expect(look.border).toBe(look.foreground);
      }
    });
  });

  test.describe("a code walkthrough", () => {
    const card = (page: Page, name: RegExp = /A click on Counter/) => page.getByRole("region", { name });
    const counter = (page: Page) => card(page).getByTestId("step-counter");
    const highlighted = (page: Page) =>
      expect.poll(() => card(page).getByTestId("code-line").evaluateAll((all) => all.flatMap((line, i) => (line.getAttribute("aria-current") === "true" ? [i + 1] : []))));
    const variables = (page: Page) => expect.poll(() => card(page).getByTestId("walkthrough-variable").allTextContents());
    const output = (page: Page) => card(page).getByTestId("walkthrough-output");
    const box = (locator: Locator) => locator.evaluate((e) => e.getBoundingClientRect().toJSON() as DOMRect);

    test("keeps code, state, output and explanation on one step, clears them, and survives a reload", async ({ page }) => {
      await startSession(page);
      const prompt = `counterwalk ${Date.now()}`;
      await send(page, prompt);
      await expect(page.getByText("Step through the renders.")).toBeVisible();
      await expect(card(page)).toContainText("Illustrated walkthrough");
      await expect(counter(page)).toHaveText("Step 1 of 4");
      await highlighted(page).toEqual([2, 6]);
      await variables(page).toEqual(["render.count= 0"]);
      await expect(output(page)).toContainText("Count: 0");
      // No rendered button: the output is text.
      await expect(output(page).getByRole("button")).toHaveCount(0);
      await expect(card(page).getByTestId("walkthrough-label")).toHaveText("Initial render.");

      // Source on the left, state and output on the right.
      const [code, state] = [await box(card(page).getByTestId("code-pane")), await box(card(page).getByTestId("walkthrough-variables"))];
      expect(code.right).toBeLessThan(state.left);

      await card(page).getByRole("button", { name: "Next" }).click();
      await highlighted(page).toEqual([3, 4]);
      await variables(page).toEqual(["handler.count= 0", "queued update= count + 1 = 1"]);
      await expect(output(page)).toContainText("Count: 0");
      await expect(card(page).getByTestId("walkthrough-status")).toContainText("It still sees count as 0");

      await card(page).focus();
      await page.keyboard.press("ArrowRight");
      await expect(counter(page)).toHaveText("Step 3 of 4");
      await highlighted(page).toEqual([]);
      await expect(card(page).getByText("No variables at this step")).toBeVisible();
      await expect(output(page)).toHaveText(/No output yet/);
      await expect(card(page).getByTestId("walkthrough-label")).toHaveCount(0);
      await page.keyboard.press("ArrowLeft");
      await highlighted(page).toEqual([3, 4]);
      await variables(page).toEqual(["handler.count= 0", "queued update= count + 1 = 1"]);
      await expect(output(page)).toContainText("Count: 0");

      await card(page).getByRole("button", { name: "Play" }).click();
      await expect(counter(page)).toHaveText("Step 4 of 4", { timeout: 10_000 });
      await variables(page).toEqual(["render.count= 1"]);
      await expect(output(page)).toContainText("Count: 1");

      await page.reload();
      await page.getByRole("button", { name: prompt }).click();
      await expect(counter(page)).toHaveText("Step 1 of 4");
      await expect(output(page)).toContainText("Count: 0");
    });

    test("stacks at 320px, keeps long lines in their panes and shows markup and dollars as text", async ({ page }) => {
      await startSession(page);
      await send(page, `longwalk ${Date.now()}`);
      await expect(page.getByText("Scroll the long line.")).toBeVisible();
      await page.setViewportSize({ width: 320, height: 800 });
      const long = card(page, /Printing a long line/);
      const [code, state, out, whole] = [
        await box(long.getByTestId("code-pane")),
        await box(long.getByTestId("walkthrough-variables")),
        await box(long.getByTestId("walkthrough-output")),
        await box(long),
      ];
      expect(code.bottom).toBeLessThanOrEqual(state.top);
      expect(state.bottom).toBeLessThanOrEqual(out.top);
      for (const pane of [code, state, out]) expect(pane.right).toBeLessThanOrEqual(whole.right);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

      await expect(long.getByTestId("code-line").first()).toContainText('const price = "$5 and $10";');
      await expect(long.getByTestId("output-text")).toContainText("<b>$5 and $10</b>");
      await expect(long.locator("b, .katex")).toHaveCount(0);
    });

    test("a prediction comes first; the walkthrough follows the answer and both survive a reload", async ({ page }) => {
      await startSession(page);
      const prompt = `predictcounter ${Date.now()}`;
      const messages = page.waitForResponse((r) => r.url().endsWith("/chat"));
      await send(page, prompt);
      const prediction = check(page);
      await expect(prediction).toContainText("After one click, what does the button show?");
      // The snippet is in the reply as a code block, before the check; nothing explains it yet.
      await expect(page.locator('[data-message-role="assistant"] pre').first()).toContainText("setCount(count + 1);");
      await expect(card(page)).toHaveCount(0);
      const sse = await (await messages).text();
      for (const secret of ["SECRET-FEEDBACK", "SECRET-EXPLANATION", "correctOptionIndex"]) expect(sse).not.toContain(secret);

      await option(page, /^Count: 0/).click();
      await expect(prediction.getByText("SECRET-FEEDBACK: the click asks for a new render.")).toBeVisible();
      await expect(page.getByText("That was incorrect. Here's how it runs.")).toBeVisible();
      await expect(card(page)).toBeVisible();
      await expect(page.getByText("Step through it to see why.")).toBeVisible();
      await expect(card(page).getByTestId("code-line").nth(3)).toContainText("setCount(count + 1);");

      await page.reload();
      await page.getByRole("button", { name: prompt }).click();
      await expect(check(page).getByText("Not quite.")).toBeVisible();
      await expect(card(page)).toHaveCount(1);
      await expect(counter(page)).toHaveText("Step 1 of 4");
    });
  });

  test("shows a safe error when the model fails, and the session still works", async ({ page }) => {
    await startSession(page);
    await send(page, "fail now");
    await expect(page.getByText("The model request failed.")).toBeVisible();
    await expect(page.getByText("PROVIDER-SECRET-DETAIL")).toHaveCount(0);

    await send(page, "hello again");
    await expect(page.getByText(/The server says/)).toBeVisible();
  });
});

test("a malformed proof retries into one inline card with rendered math", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "New session" }).first().click();
  await page.getByRole("textbox", { name: "Message" }).fill("repairproof");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("The repaired proof is inline.")).toBeVisible();
  const proof = page.getByRole("region", { name: /Sum/ });
  await expect(proof).toHaveCount(1);
  await expect(proof.getByTestId("worked-step").locator(".katex")).toHaveCount(1);
  await page.reload();
  await page.getByRole("button", { name: "repairproof", exact: true }).click();
  await expect(page.getByRole("region", { name: /Sum/ }).getByTestId("worked-step").locator(".katex")).toHaveCount(1);
});
