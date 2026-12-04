import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteSession, renameSession, type Session } from "./api.js";
import { isRoadmapSession } from "./session-groups.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarInput, SidebarMenuAction } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** The longest title the server accepts. */
const MAX_TITLE = 120;

/**
 * The actions on one sidebar entry, behind a menu that shows on hover or focus. `sub` places it on an entry nested
 * under a roadmap, where it shows on hovering that entry rather than the whole group.
 */
export function SessionMenu({ onRename, onDelete, sub }: { onRename: () => void; onDelete: () => void; sub?: boolean }) {
  // Rename moves focus into the title field, so the menu mustn't hand it back to its trigger on closing.
  const renaming = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {sub ? (
          <button
            type="button"
            aria-label="Session actions"
            data-sidebar="menu-sub-action"
            className={cn(
              "text-sidebar-foreground ring-sidebar-ring hover:bg-sidebar-accent hover:text-sidebar-accent-foreground absolute top-1 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 outline-hidden focus-visible:ring-2 [&>svg]:size-4 [&>svg]:shrink-0",
              "group-focus-within/menu-sub-item:opacity-100 group-hover/menu-sub-item:opacity-100 data-[state=open]:opacity-100 md:pointer-fine:opacity-0",
              "group-data-[collapsible=icon]:hidden",
            )}
          >
            <MoreHorizontal />
          </button>
        ) : (
          <SidebarMenuAction showOnHover aria-label="Session actions">
            <MoreHorizontal />
          </SidebarMenuAction>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="right"
        align="start"
        onCloseAutoFocus={(event) => {
          if (!renaming.current) return;
          renaming.current = false;
          event.preventDefault();
          onRename();
        }}
      >
        <DropdownMenuItem onSelect={() => (renaming.current = true)}>
          <Pencil />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          <Trash2 />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Edits a sidebar entry's title in place of its button. Enter or leaving the field saves, Esc cancels;
 * an empty or unchanged title saves nothing. A failure keeps the field open with the error below it.
 */
export function SessionTitleEditor({
  session,
  onDone,
  onRenamed,
}: {
  session: Session;
  onDone: () => void;
  onRenamed: (session: Session) => void;
}) {
  const [title, setTitle] = useState(session.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  // Enter and Esc end editing, and the field's blur that follows mustn't save a second time.
  const finished = useRef(false);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const save = async () => {
    if (finished.current || saving) return;
    const next = title.trim();
    if (!next || next === session.title) {
      finished.current = true;
      return onDone();
    }
    setSaving(true);
    setError(undefined);
    const result = await renameSession(session.id, next);
    setSaving(false);
    if (!result.ok) {
      setError(result.error);
      input.current?.focus();
      return;
    }
    finished.current = true;
    onRenamed(result.value);
    onDone();
  };

  return (
    <div className="px-0.5 py-0.5">
      <SidebarInput
        ref={input}
        value={title}
        maxLength={MAX_TITLE}
        readOnly={saving}
        aria-label="Title"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `rename-error-${session.id}` : undefined}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          } else if (e.key === "Escape") {
            e.preventDefault();
            // Esc would also close the mobile sidebar around this field.
            e.stopPropagation();
            finished.current = true;
            onDone();
          }
        }}
        onBlur={() => void save()}
      />
      {error && (
        <p id={`rename-error-${session.id}`} className="text-destructive px-1 pt-1 text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Asks before deleting a session; `session` set opens it. */
export function DeleteSessionDialog({
  session,
  onClose,
  onDeleted,
}: {
  session: Session | undefined;
  onClose: () => void;
  onDeleted: (session: Session) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const confirm = async () => {
    if (!session) return;
    setBusy(true);
    setError(undefined);
    const result = await deleteSession(session.id);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onDeleted(session);
  };

  return (
    <AlertDialog
      open={Boolean(session)}
      onOpenChange={(open) => {
        if (open || busy) return;
        setError(undefined);
        onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="font-heading wrap-anywhere">Delete “{session?.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {session && isRoadmapSession(session)
              ? "This deletes the roadmap and its placement chat. It can't be undone. Its courses are kept, with their lessons and everything you've answered in them: they're only detached from the roadmap and move back into your list."
              : session?.courseId
              ? "This deletes the course with its syllabus, lessons and every lesson's chat. It can't be undone. What Mivra remembers about you and your library sources are kept."
              : "This deletes the session and its messages. It can't be undone. What Mivra remembers about you and your library sources are kept."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p className="text-destructive text-sm" role="alert">{error}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              // Stay open until the server answers, so a failure can be shown here.
              event.preventDefault();
              void confirm();
            }}
          >
            {busy && <Spinner />}
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
