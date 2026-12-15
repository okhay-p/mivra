import { useCallback, useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { MODEL_CHANGED, OPEN_USAGE, PROVIDERS_CHANGED, getModelTasks, resetModelTask, setModelTask, type ModelSelection, type ModelTaskId, type ModelTaskView } from "./api.js";
import { ConnectAndroid } from "./ConnectAndroid.js";
import { ConnectCli } from "./ConnectCli.js";
import { ModelPicker, modelLabel, useModelPicker, type ModelPickerState } from "./ModelPicker.js";

/** What each overridable task does, as Settings describes it. */
const TASKS: Record<ModelTaskId, { title: string; label: string; description: string; note?: string }> = {
  lesson: { title: "Lesson generation", label: "Lesson model", description: "Writes each lesson's outline and sections in the background." },
  notes: {
    title: "Reading imported notes",
    label: "Note-reading model",
    description: "Reads notes you import and records the concepts and memories they cover. A cheaper model usually works well here.",
  },
  review: {
    title: "Code reviews",
    label: "Code review model",
    description: "Reviews your project milestones, decides whether they pass, and settles disputes about a review or a test case.",
    note: "A weaker model grades less reliably.",
  },
};

/** App-wide settings. Its Models section sets the main model and background tasks' overrides (issue #71). */
export function SettingsPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full overflow-y-auto sm:max-w-md"
        // The opening button isn't the Sheet's trigger, and on mobile it unmounts with the sidebar.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          const target = document.querySelector<HTMLElement>("[data-settings-trigger]") ?? document.querySelector<HTMLElement>('[data-sidebar="trigger"]');
          target?.focus();
        }}
      >
        <SheetHeader>
          <SheetTitle className="font-heading">Settings</SheetTitle>
          <SheetDescription>Settings apply from the next reply, lesson or background job; anything already running keeps its model.</SheetDescription>
        </SheetHeader>
        {open && <ModelsSection />}
        {open && (
          <section aria-labelledby="settings-usage" className="flex flex-col gap-2 px-4 pb-4">
            <h3 id="settings-usage" className="font-heading text-base font-medium">Usage</h3>
            <p className="text-muted-foreground text-sm">
              Tokens and costs of Mivra's model calls, custom prices and clearing the history are on the Usage page.
            </p>
            <div>
              <Button type="button" variant="outline" size="sm" onClick={() => window.dispatchEvent(new Event(OPEN_USAGE))}>
                Open Usage
              </Button>
            </div>
          </section>
        )}
        {open && <ConnectAndroid />}
        {open && <ConnectCli />}
      </SheetContent>
    </Sheet>
  );
}

function ModelsSection() {
  const picker = useModelPicker();
  const [tasks, setTasks] = useState<ModelTaskView[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let stale = false;
    let loaded = false;
    let seq = 0;
    const load = () => {
      const id = ++seq;
      void getModelTasks().then((result) => {
        if (stale || id !== seq) return;
        if (result.ok) {
          loaded = true;
          setTasks(result.value);
          setError(undefined);
        } else setError(result.error);
      });
    };
    const syncMain = (event: Event) => {
      const next = (event as CustomEvent<ModelSelection | undefined>).detail;
      if (!next || !loaded) return load();
      seq++;
      setTasks((prev) => prev?.map((t) => (t.override ? t : { ...t, effective: next })));
    };
    load();
    window.addEventListener(MODEL_CHANGED, syncMain);
    window.addEventListener(PROVIDERS_CHANGED, load);
    return () => {
      stale = true;
      window.removeEventListener(MODEL_CHANGED, syncMain);
      window.removeEventListener(PROVIDERS_CHANGED, load);
    };
  }, []);

  const replace = useCallback((task: ModelTaskView) => setTasks((prev) => prev?.map((t) => (t.id === task.id ? task : t))), []);

  return (
    <section aria-labelledby="settings-models" className="flex flex-col gap-4 px-4 pb-4">
      <div className="flex flex-col gap-1">
        <h3 id="settings-models" className="font-heading text-base font-medium">Models</h3>
        <p className="text-muted-foreground text-sm">
          Choose the main model here or in the picker under the message box. Background tasks follow it unless you give them their own model below.
        </p>
      </div>
      <MainModelRow picker={picker} />
      {error && <p className="text-destructive text-sm" role="alert">{error}</p>}
      {/* The tasks are known up front, so each takes its row's place while loading and the sections below stay put. */}
      {!tasks && !error && (Object.keys(TASKS) as ModelTaskId[]).map((id) => <TaskRowLoading key={id} id={id} />)}
      {tasks?.map((task) => <TaskRow key={task.id} task={task} picker={picker} onChange={replace} />)}
    </section>
  );
}

/** The app-wide main model, kept in sync with the picker under the chat composer. */
function MainModelRow({ picker }: { picker: ModelPickerState }) {
  return (
    <div role="group" aria-labelledby="model-main" className="flex flex-col gap-2 rounded-md border p-3">
      <h4 id="model-main" className="text-sm font-medium">Main model</h4>
      <p className="text-muted-foreground text-sm">
        Used for chat, new courses and syllabuses, and any task left on "Uses main model".
      </p>
      {picker.view ? (
        <ModelPicker state={picker} label="Main model" />
      ) : picker.error ? (
        <p className="text-destructive text-sm" role="alert">{picker.error}</p>
      ) : (
        <Skeleton className="h-9 w-48" />
      )}
    </div>
  );
}

/** A task's row while its model loads, the size of the row it becomes. */
function TaskRowLoading({ id }: { id: ModelTaskId }) {
  const { title, description } = TASKS[id];
  return (
    <div role="status" aria-label={`${title}: loading`} className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium">{title}</h4>
        <Skeleton className="h-5.5 w-28 rounded-full" />
      </div>
      <p className="text-muted-foreground text-sm">{description}</p>
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-8 w-40" />
    </div>
  );
}

function TaskRow({ task, picker, onChange }: { task: ModelTaskView; picker: ModelPickerState; onChange: (task: ModelTaskView) => void }) {
  const { title, label, description, note } = TASKS[task.id];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const view = picker.view;
  const name = (selection: ModelSelection) => modelLabel(selection.model, view?.models, view?.providers);

  const save = async (action: () => ReturnType<typeof resetModelTask>) => {
    setBusy(true);
    setError(undefined);
    const result = await action();
    setBusy(false);
    if (result.ok) onChange(result.value);
    else setError(result.error);
  };

  return (
    <div role="group" aria-labelledby={`task-${task.id}`} className="flex flex-col gap-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={`task-${task.id}`} className="text-sm font-medium">{title}</h4>
        <Badge variant={task.override ? "default" : "secondary"}>{task.override ? "Own model" : "Uses main model"}</Badge>
      </div>
      <p className="text-muted-foreground text-sm">{description}</p>
      {note && <p className="text-muted-foreground text-xs">{note}</p>}
      {task.override ? (
        <p className="text-sm">Always uses the model below, whatever the main model is.</p>
      ) : (
        <p className="text-sm">
          Follows the main model, now {name(task.effective)}. Choose a model below to use another one for this task.
        </p>
      )}
      {task.unavailable && (
        <Alert variant="destructive">
          <AlertTitle>{name(task.effective)} can't be used for this task</AlertTitle>
          <AlertDescription>
            <p>{task.unavailable}</p>
            <p>Choose another model, or use the main model. Until then, this task fails rather than switching models.</p>
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <ModelPicker
          state={picker}
          disabled={busy}
          label={label}
          value={task.effective}
          unavailable={null}
          onChoose={(selection) => void save(() => setModelTask(task.id, selection))}
        />
        {task.override && (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void save(() => resetModelTask(task.id))}>
            Use main model
          </Button>
        )}
      </div>
      {error && <p className="text-destructive text-sm" role="alert">{error}</p>}
    </div>
  );
}
