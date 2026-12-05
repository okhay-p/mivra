import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MODEL_CHANGED, type CatalogModel, type ModelPickerView, type ModelSelection, type ModelTaskId, type ModelTaskView } from "../src/api.js";
import { SettingsPanel } from "../src/SettingsPanel.js";

const model = (id: string, name: string, reasoning: CatalogModel["reasoning"] = null): CatalogModel => ({
  id: `openrouter:${id}`,
  name,
  contextLength: 1000,
  price: null,
  reasoning,
});
const main = model("vendor/main", "Vendor: Main", { efforts: ["low", "high"], defaultEffort: null });
const cheap = model("vendor/cheap", "Vendor: Cheap", { efforts: ["low", "max"], defaultEffort: null });
const picker: ModelPickerView = {
  current: { model: main.id, effort: "high" },
  recent: [main.id],
  pinned: [],
  suggested: [cheap.id],
  models: [main, cheap],
  catalog: "fresh",
  providers: [],
  unavailable: null,
};
const inherited = (id: ModelTaskId, effective: ModelSelection = picker.current): ModelTaskView => ({ id, override: null, effective, unavailable: null });
const defaultTasks = (): ModelTaskView[] => [inherited("lesson"), inherited("notes"), inherited("review")];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Serves the picker and the task list; PUTs save the main model or a task override, DELETE resets a task. */
function serve(tasks: ModelTaskView[] = defaultTasks()) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let current = picker.current;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = String(request?.url ?? input);
    const method = init?.method ?? request?.method ?? "GET";
    if (url.includes("/settings/model") && method === "PUT") {
      const body = JSON.parse(String(init?.body ?? (await request!.text()))) as ModelSelection;
      current = body;
      calls.push({ url, method, body });
      return json(body);
    }
    const taskMatch = /\/settings\/tasks\/(lesson|notes|review)$/.exec(url);
    if (taskMatch) {
      const id = taskMatch[1] as ModelTaskId;
      const body = method === "PUT" ? (JSON.parse(String(init?.body ?? (await request!.text()))) as ModelSelection) : undefined;
      calls.push({ url, method, body });
      return json(body ? { id, override: body, effective: body, unavailable: null } : inherited(id, current));
    }
    if (url.includes("/settings/tasks")) return json({ tasks });
    return json({ ...picker, current });
  });
  return calls;
}

beforeAll(() => {
  // cmdk scrolls the active item into view; jsdom has no layout.
  Element.prototype.scrollIntoView ??= () => {};
});

describe("SettingsPanel", () => {
  it("shows the main model and task rows, and updates inherited tasks when the main model changes", async () => {
    const calls = serve([
      inherited("lesson"),
      { id: "notes", override: { model: cheap.id, effort: null }, effective: { model: cheap.id, effort: null }, unavailable: null },
      inherited("review"),
    ]);
    render(<SettingsPanel open onOpenChange={() => {}} />);

    const mainRow = await screen.findByRole("group", { name: "Main model" });
    expect(mainRow.textContent).toContain("Used for chat, new courses and syllabuses");
    const lessonRow = await screen.findByRole("group", { name: "Lesson generation" });
    const notesRow = await screen.findByRole("group", { name: "Reading imported notes" });
    const reviewRow = await screen.findByRole("group", { name: "Code reviews" });
    expect(reviewRow.textContent).toContain("A weaker model grades less reliably.");
    expect(lessonRow.textContent).toContain("Follows the main model, now Main");
    expect(reviewRow.textContent).toContain("Follows the main model, now Main");
    expect(within(notesRow).getByText("Own model")).toBeTruthy();

    fireEvent.click(within(mainRow).getByRole("button", { name: "Main model: Main. Change model" }));
    fireEvent.click(await screen.findByRole("option", { name: /Vendor: Cheap/ }));
    await waitFor(() => expect(calls).toEqual([{ url: expect.stringMatching(/\/settings\/model$/), method: "PUT", body: { model: cheap.id, effort: null } }]));
    expect(await within(mainRow).findByRole("button", { name: "Main model: Cheap. Change model" })).toBeTruthy();
    // Inherited task rows immediately reflect the new main model; overridden rows keep their own model.
    expect(lessonRow.textContent).toContain("Follows the main model, now Cheap");
    expect(reviewRow.textContent).toContain("Follows the main model, now Cheap");
    expect(within(notesRow).getByText("Own model")).toBeTruthy();

    // External main-model changes (e.g. from the chat composer) also update the Settings rows.
    act(() => {
      window.dispatchEvent(new CustomEvent<ModelSelection>(MODEL_CHANGED, { detail: { model: main.id, effort: "low" } }));
    });
    await waitFor(() => expect(lessonRow.textContent).toContain("Follows the main model, now Main"));
    expect(within(mainRow).getByRole("button", { name: "Main model: Main. Change model" })).toBeTruthy();
    // Sheet + Popover + cmdk in jsdom can exceed 5 s when the whole web suite runs at once.
  }, 15_000);

  it("shows lesson generation following the main model, and saves an override when a model is chosen", async () => {
    const calls = serve(defaultTasks());
    render(<SettingsPanel open onOpenChange={() => {}} />);
    const row = await screen.findByRole("group", { name: "Lesson generation" });
    expect(within(row).getByText("Uses main model")).toBeTruthy();
    expect(row.textContent).toContain("Follows the main model, now Main");
    expect(within(row).queryByRole("button", { name: "Use main model" })).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Lesson model: Main. Change model" }));
    fireEvent.click(await screen.findByRole("option", { name: /Vendor: Cheap/ }));
    // The main model's effort isn't one Cheap offers, so the override uses Cheap's default.
    await waitFor(() => expect(calls).toEqual([{ url: expect.stringMatching(/\/settings\/tasks\/lesson$/), method: "PUT", body: { model: cheap.id, effort: null } }]));
    expect(await within(row).findByText("Own model")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Lesson model: Cheap. Change model" })).toBeTruthy();
    // No pin: pinning belongs to the main picker.
    expect(within(row).queryByRole("button", { name: /^Pin / })).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Use main model" }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ url: expect.stringMatching(/\/settings\/tasks\/lesson$/), method: "DELETE", body: undefined }));
    expect(await within(row).findByText("Uses main model")).toBeTruthy();
  });

  it("explains an override that can't run, with a way back to the main model", async () => {
    serve([{ id: "lesson", override: { model: cheap.id, effort: "max" }, effective: { model: cheap.id, effort: "max" }, unavailable: 'Vendor: Cheap no longer offers the "max" effort.' }]);
    render(<SettingsPanel open onOpenChange={() => {}} />);
    const row = await screen.findByRole("group", { name: "Lesson generation" });
    const alert = await within(row).findByRole("alert");
    expect(alert.textContent).toContain("Cheap can't be used for this task");
    expect(alert.textContent).toContain('no longer offers the "max" effort');
    expect(within(row).getByRole("button", { name: "Use main model" })).toBeTruthy();
  });
});
