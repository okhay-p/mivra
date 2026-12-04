import { expect, test, type Page } from "../fixtures.js";

const authHeaders = async (page: Page) => ({ Authorization: `Bearer ${await page.locator('meta[name="mivra-token"]').getAttribute("content")}` });

test("a roadmap starts from the first screen, shows its tiers, takes assertions and links, and is deleted without its courses", async ({ page, request }) => {
  await page.goto("/");
  const goal = `Systems programming roadmapplan ${Date.now()}`;
  await page.getByRole("textbox", { name: "What do you want to learn?" }).fill(goal);
  // The roadmap is a third format in the plan sentence, not a third button in the sidebar.
  await expect(page.locator('[data-slot="sidebar-header"] [data-slot="sidebar-menu-item"]')).toHaveCount(2);
  await page.getByRole("button", { name: /^Format: short lessons/ }).click();
  await page.getByRole("menuitemradio", { name: "A learning roadmap" }).click();
  const plan = page.getByRole("region", { name: "Your roadmap" });
  await expect(plan).toContainText("Mivra will plan this as a learning roadmap of course-sized steps");
  await page.getByRole("button", { name: "Start roadmap" }).click();

  // The goal opens the placement chat, which writes the roadmap; the page becomes its layered view.
  const bar = page.getByRole("region", { name: "Roadmap" });
  await expect(bar).toContainText("0 of 5 done");
  // The open roadmap's own entry, read once the roadmap is written (its title changes as it is).
  const sessionId = await page.locator('[data-roadmap-id] [data-session-id][data-active="true"]').getAttribute("data-session-id");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Systems Programming Roadmap");
  await expect(page.locator(`[data-session-id="${sessionId}"]`)).toContainText("Systems Programming Roadmap");

  // Prerequisites sit in tiers above the steps that build on them.
  const tier = (n: number) => page.getByRole("list", { name: `Tier ${n}` });
  await expect(tier(1).getByRole("button")).toHaveText([/C basics/, /Sockets/]);
  await expect(tier(2).getByRole("button")).toHaveText([/Memory & pointers/, /Processes & scheduling/]);
  await expect(tier(3).getByRole("button")).toHaveText([/Build a toy shell/]);
  const card = (key: string) => page.locator(`[data-node-key="${key}"]`);
  const shell = card("shell");
  const top = async (key: string) => (await card(key).boundingBox())!.y;
  expect(await top("c-basics")).toBeLessThan(await top("memory"));
  expect(await top("memory")).toBeLessThan(await top("shell"));
  await expect(shell).toContainText("Project");
  await expect(shell).toContainText("Not started");
  await expect(shell).toContainText("Recommended before: Memory & pointers, Processes & scheduling");

  // A node opens its details: advisory prerequisites, and the learner's own assertions.
  await shell.click();
  const sheet = page.getByRole("dialog", { name: "Build a toy shell" });
  await expect(sheet).toContainText("Build a small Unix shell.");
  await expect(sheet).toContainText("advice, not a lock");
  await sheet.getByRole("button", { name: "Mark as known" }).click();
  await expect(shell.locator('[data-assertion="known"]')).toBeVisible();
  await sheet.getByRole("button", { name: "Clear “Known”" }).click();
  await expect(shell.locator("[data-assertion]")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Skip" }).click();
  await expect(shell.locator('[data-assertion="skipped"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // An existing course can be linked to a node; the sidebar then groups it under the roadmap.
  const courseGoal = `Sockets in C ${Date.now()}`;
  const started = await request.post("/api/courses", { headers: await authHeaders(page), data: { goal: courseGoal } });
  expect(started.status()).toBe(201);
  const courseSessionId = ((await started.json()) as { session: { id: string } }).session.id;
  await page.reload();
  await page.locator(`[data-session-id="${sessionId}"]`).click();
  await card("sockets").click();
  const sockets = page.getByRole("dialog", { name: "Sockets" });
  await sockets.getByRole("button", { name: "Link existing course" }).click();
  await page.getByRole("menuitem", { name: courseGoal.slice(0, 60) }).click();
  await expect(sockets).toContainText(courseGoal.slice(0, 60));
  await expect(card("sockets")).toContainText(courseGoal.slice(0, 60));
  const group = page.locator(`[data-roadmap-id]`).filter({ has: page.locator(`[data-session-id="${sessionId}"]`) });
  await page.keyboard.press("Escape");
  await expect(sockets).toHaveCount(0);
  // The group holding the most recent course opens by itself.
  await expect(group.getByRole("list", { name: /^Courses in / }).locator(`[data-session-id="${courseSessionId}"]`)).toBeVisible();

  // Its chevron folds the group away, and the roadmap's own entry still opens the roadmap.
  await group.getByRole("button", { name: /^Hide courses in / }).click();
  await expect(page.locator(`[data-session-id="${courseSessionId}"]`)).toHaveCount(0);
  await group.getByRole("button", { name: /^Show courses in / }).click();
  await expect(page.locator(`[data-session-id="${courseSessionId}"]`)).toBeVisible();

  // Renaming a linked course from the sidebar updates the roadmap shown beside it.
  const child = group.getByRole("listitem").filter({ has: page.locator(`[data-session-id="${courseSessionId}"]`) });
  await child.hover();
  await child.getByRole("button", { name: "Session actions" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Renamed sockets course");
  await page.keyboard.press("Enter");
  await expect(card("sockets")).toContainText("Renamed sockets course");

  // Deleting the roadmap says, and does, keep its courses: they move back into the list.
  const item = page.locator(`[data-roadmap-id]`).filter({ has: page.locator(`[data-session-id="${sessionId}"]`) });
  await item.locator(`[data-session-id="${sessionId}"]`).hover();
  await item.getByRole("button", { name: "Session actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Its courses are kept");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(page.locator(`[data-session-id="${sessionId}"]`)).toHaveCount(0);
  const course = page.locator(`[data-session-id="${courseSessionId}"]`);
  await expect(course).toBeVisible();
  await expect(page.locator("[data-roadmap-id]").locator(`[data-session-id="${courseSessionId}"]`)).toHaveCount(0);
  expect((await request.get(`/api/sessions/${courseSessionId}/course`, { headers: await authHeaders(page) })).status()).toBe(200);
  await page.reload();
  await expect(page.locator(`[data-session-id="${courseSessionId}"]`)).toBeVisible();
  await expect(page.locator(`[data-session-id="${sessionId}"]`)).toHaveCount(0);
});

test("in the icon-collapsed sidebar, a roadmap's icon opens the roadmap", async ({ page }) => {
  await page.goto("/");
  const goal = `Collapsed roadmapplan ${Date.now()}`;
  await page.getByRole("textbox", { name: "What do you want to learn?" }).fill(goal);
  await page.getByRole("button", { name: /^Format: short lessons/ }).click();
  await page.getByRole("menuitemradio", { name: "A learning roadmap" }).click();
  await page.getByRole("button", { name: "Start roadmap" }).click();
  await expect(page.getByRole("region", { name: "Roadmap" })).toContainText("0 of 5 done");
  const sessionId = await page.locator('[data-roadmap-id] [data-session-id][data-active="true"]').getAttribute("data-session-id");

  await page.getByRole("button", { name: "New course" }).click();
  await expect(page.getByRole("button", { name: "Start course" })).toBeVisible();
  await page.getByRole("button", { name: "Toggle Sidebar" }).first().click();
  await expect(page.locator('[data-slot="sidebar"][data-collapsible="icon"]')).toHaveCount(1);
  await page.locator(`[data-session-id="${sessionId}"]`).click();
  await expect(page.getByRole("region", { name: "Roadmap" })).toContainText("0 of 5 done");
});

test("spawns a course from a roadmap node with advisory warning, confirms inherit assumptions, and navigates back via CourseBar", async ({ page }) => {
  await page.goto("/");
  const goal = `Systems inherit roadmapplan ${Date.now()}`;
  await page.getByRole("textbox", { name: "What do you want to learn?" }).fill(goal);
  await page.getByRole("button", { name: /^Format: short lessons/ }).click();
  await page.getByRole("menuitemradio", { name: "A learning roadmap" }).click();
  await page.getByRole("button", { name: "Start roadmap" }).click();

  await expect(page.getByRole("region", { name: "Roadmap" })).toContainText("0 of 5 done");

  // Open a node whose prerequisites are unfinished: Build a toy shell (project, inherits C from roadmap).
  await page.locator('[data-node-key="shell"]').click();
  const sheet = page.getByRole("dialog", { name: "Build a toy shell" });
  await expect(sheet.locator("[data-prerequisite-warning]")).toContainText("Recommended first: Memory & pointers, Processes & scheduling");
  await expect(sheet.getByRole("group", { name: "Course format" }).getByRole("button", { name: "Project" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByRole("group", { name: "Placement" }).getByRole("button", { name: "From roadmap" })).toHaveAttribute("aria-pressed", "true");
  const langInput = sheet.getByLabel("Language");
  await expect(langInput).toHaveValue("C");

  // Override language to Rust and start the course despite unfinished prerequisites (advisory, never a lock).
  await langInput.fill("Rust");
  await sheet.getByRole("button", { name: "Start course" }).click();

  // Course opens with CourseBar breadcrumb back to the roadmap and single-turn inherit assumptions confirmation.
  const courseBar = page.getByRole("region", { name: "Course" });
  await expect(courseBar).toContainText("Placement interview");
  await expect(courseBar).toContainText("Project");
  const backLink = courseBar.locator("[data-roadmap-back]");
  await expect(backLink).toHaveText("Systems Programming Roadmap");
  await expect(page.getByText("Assuming your roadmap placement using Rust — look right?")).toBeVisible();

  // Confirm assumptions -> tutor writes the syllabus.
  await page.getByRole("textbox", { name: "Message" }).fill("Looks right!");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Your syllabus is ready.")).toBeVisible();
  await expect(courseBar).toContainText("In progress");
  await expect(courseBar).toContainText("Syllabus · 2 milestones");

  // Navigate back to the roadmap via the CourseBar breadcrumb; node now shows In progress and its linked course.
  await backLink.click();
  await expect(page.getByRole("region", { name: "Roadmap" })).toContainText("0 of 5 done");
  const shellCard = page.locator('[data-node-key="shell"]');
  await expect(shellCard).toContainText("In progress");
  await expect(shellCard).toContainText("Build a Toy Shell");
});

test("the roadmap tutor changes unstarted steps as a new version, highlights them with its reason, and undoes it", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "What do you want to learn?" }).fill(`Systems change roadmapplan ${Date.now()}`);
  await page.getByRole("button", { name: /^Format: short lessons/ }).click();
  await page.getByRole("menuitemradio", { name: "A learning roadmap" }).click();
  await page.getByRole("button", { name: "Start roadmap" }).click();
  const bar = page.getByRole("region", { name: "Roadmap" });
  await expect(bar).toContainText("0 of 5 done");
  const sessionId = await page.locator('[data-roadmap-id] [data-session-id][data-active="true"]').getAttribute("data-session-id");
  const card = (key: string) => page.locator(`[data-node-key="${key}"]`);

  // Explain from a step's sheet asks the tutor and leaves the roadmap as it is.
  await card("sockets").click();
  await page.getByRole("dialog", { name: "Sockets" }).getByRole("button", { name: "Explain: Sockets" }).click();
  const drawer = page.getByRole("dialog", { name: "Tutor" });
  await expect(drawer).toContainText('Explain "Sockets"');
  await expect(drawer.getByText("The server says the answer was")).toBeVisible();
  await expect(page.locator("[data-roadmap-change]")).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(drawer).toHaveCount(0);

  // Ctrl+K opens the tutor; asking for a change writes version 2.
  await page.keyboard.press("Control+k");
  await expect(drawer).toBeVisible();
  await drawer.getByRole("textbox", { name: "Message" }).fill("roadmapchange: add signals and rename sockets");
  await drawer.getByRole("button", { name: "Send" }).click();
  await expect(drawer.getByText("I added a Signals step and renamed Sockets.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);

  const banner = page.locator("[data-roadmap-change]");
  await expect(banner).toContainText("Mivra changed the roadmap (version 2): Added 'Signals' after 'Processes & scheduling'");
  await expect(bar).toContainText("0 of 6 done");
  await expect(card("signals")).toHaveAttribute("data-changed", "true");
  await expect(card("signals")).toContainText("Changed in v2");
  await expect(card("sockets")).toContainText("Network programming");
  await expect(card("sockets")).toHaveAttribute("data-changed", "true");
  await expect(card("memory")).not.toHaveAttribute("data-changed", "true");

  // Undo restores the steps as they were, as a new version without a highlight.
  await banner.getByRole("button", { name: "Undo" }).click();
  await expect(banner).toHaveCount(0);
  await expect(bar).toContainText("0 of 5 done");
  await expect(card("signals")).toHaveCount(0);
  await expect(card("sockets")).toContainText("Sockets");
  await expect(page.locator("[data-changed]")).toHaveCount(0);
  await page.reload();
  await page.locator(`[data-session-id="${sessionId}"]`).click();
  await expect(bar).toContainText("0 of 5 done");
  await expect(card("sockets")).toContainText("Sockets");
  await expect(page.locator("[data-roadmap-change]")).toHaveCount(0);
});

test("a course whose goal is a whole discipline offers to turn it into a roadmap", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "What do you want to learn?" }).fill(`Systems broadgoal roadmapplan ${Date.now()}`);
  await page.getByRole("button", { name: "Start course" }).click();
  const suggestion = page.locator("[data-roadmap-suggestion]");
  await expect(suggestion).toContainText("This goal may be bigger than one course. Systems programming spans several courses");
  await suggestion.getByRole("button", { name: "Turn this into a roadmap" }).click();
  // The roadmap opens with the same goal and runs its own placement, which writes the roadmap.
  await expect(page.getByRole("region", { name: "Roadmap" })).toContainText("0 of 5 done");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Systems Programming Roadmap");
});
