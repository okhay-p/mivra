import { useStickToBottom } from "use-stick-to-bottom";
import { Conversation, ConversationContent, ConversationScrollButton } from "@/components/ai-elements/conversation";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import type { ArtifactView, CourseLessonsView, CourseView, LessonView } from "@mivra/protocol";
import { CHATGPT_USAGE_LIMIT_ERROR } from "@mivra/protocol";
import { BarChart3, BookOpen, Brain, ChevronRight, GraduationCap, KeyRound, Library, MessageSquare, MessagesSquare, Plus, Route, Settings, SquarePlus, Waypoints } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from "react";
import { OPEN_SETTINGS, OPEN_USAGE, addToLesson, attachLibraryDocument, createSessionTextDocument, deleteSession, undoSyllabusChange, api, authHeaders, createSession, errorMessage, type Session, getCourse, getDueReviews, getProviderKeys, listCourseLessons, loadMessages, startLesson, startRoadmap, token } from "./api.js";
import { ArtifactPart } from "./artifacts/ArtifactPart.js";
import { artifactData, artifactViewsIn, isReplyInProgress, mergeViews } from "./chat-artifacts.js";
import { CourseBar, StartCourseForm, type CoursePlanDraft, type StartedCourse } from "./Course.js";
import { CourseIcon } from "./CourseIcon.js";
import { LessonPage, TopicList, type LessonSection } from "./Lesson.js";
import { AttachButton, DocumentChips, LibraryAttachButton, notifyDocumentsChanged, useDocuments, type Documents } from "./Documents.js";
import { ChainOfThought, ChainOfThoughtHeader, ChainOfThoughtContent, ChainOfThoughtStep } from "@/components/ai-elements/chain-of-thought";
import { MathText } from "./MathText.js";
import { ImportsPanel } from "./ImportsPanel.js";
import { MemoryPanel } from "./MemoryPanel.js";
import { ModelPicker, modelLabel, useModelPicker, type ModelPickerState } from "./ModelPicker.js";
import { ALL_CONCEPTS, NotesGraph } from "./NotesGraph.js";
import { ProvidersPanel, hasAnyKey } from "./ProvidersPanel.js";
import { SettingsPanel } from "./SettingsPanel.js";
import { SourcesPanel } from "./SourcesPanel.js";
import { UsagePanel } from "./UsagePanel.js";
import { ChatGptWelcome, UsageLimitNotice } from "./ChatGpt.js";
import { ThemeToggle } from "./ThemeToggle.js";
import { useTheme, type ThemeChoice } from "./theme.js";
import { RoadmapSession, type LinkableCourse } from "./Roadmap.js";
import { autoExpandedRoadmaps, groupSessions, isRoadmapSession, sidebarEntries } from "./session-groups.js";
import { DeleteSessionDialog, SessionMenu, SessionTitleEditor } from "./SessionActions.js";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyMedia } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

/** What the main pane shows: the start-a-course form, an unsaved chat, or a saved session. */
type Pane = { kind: "start" } | { kind: "draft" } | { kind: "session"; id: string };

/** What a session created from a course or a draft starts with, applied once when it opens. */
interface SessionStart {
  sessionId: string;
  /** Sent as the first message. */
  message?: string;
  /** Uploaded to the session. */
  file?: File;
  /** Documents already uploaded to the session, shown with the first message. */
  documentIds?: string[];
  /** Put in the message box, unsent. */
  input?: string;
}

export function App() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [pane, setPane] = useState<Pane>({ kind: "start" });
  const activeId = pane.kind === "session" ? pane.id : undefined;
  const [error, setError] = useState<string>();
  const [start, setStart] = useState<SessionStart>();
  // The draft lives here, so its text survives the pane showing something else for a while.
  const [draftText, setDraftText] = useState("");
  const [draftFocus, setDraftFocus] = useState(0);
  // Unsent composer text by session id, so opening Memory or another screen doesn't lose it.
  const sessionDrafts = useRef<Record<string, string>>({});
  // Unfinished start-course plan, so opening Memory doesn't clear a typed goal, choices or pasted sources.
  const coursePlanDraft = useRef<CoursePlanDraft | undefined>(undefined);

  // Concepts due for review, for the count beside Memory. Refreshed with the sessions, after each reply.
  const [dueCount, setDueCount] = useState(0);
  const refreshDue = () => {
    if (!token) return;
    void getDueReviews().then((result) => {
      if (result.ok) setDueCount(result.value.total);
    });
  };

  const refreshSessions = async () => {
    refreshDue();
    try {
      const res = await api.sessions.$get();
      if (!res.ok) return setError(await errorMessage(res));
      setSessions(await res.json());
      setError(undefined);
    } catch {
      setError("Can't reach the Mivra server.");
    }
  };

  useEffect(() => {
    void refreshSessions();
  }, []);

  /** New session opens a draft; nothing is saved until it's sent or given a file. */
  const openDraft = () => {
    setPane({ kind: "draft" });
    setDraftFocus((n) => n + 1);
  };

  const openStarted = (session: Session, begin: Omit<SessionStart, "sessionId">) => {
    setSessions((prev) => [session, ...prev]);
    setStart({ sessionId: session.id, ...begin });
    setPane({ kind: "session", id: session.id });
  };

  const startedCourse = ({ session, goal, documentIds }: StartedCourse) => {
    coursePlanDraft.current = undefined;
    openStarted(session, { message: goal, documentIds });
  };

  const savedDraft = (session: Session, begin: Omit<SessionStart, "sessionId">) => {
    setDraftText("");
    openStarted(session, begin);
  };

  // Either the global concept graph (ALL_CONCEPTS) or an import's notes graph, shown in place of the pane (ADR-014).
  const [graphScope, setGraphScope] = useState<string>();
  // The Memory screen, shown in place of the pane like the graphs (issue #164).
  const [memoryOpen, setMemoryOpen] = useState(false);
  /** Leaves the Memory screen; answers given meanwhile may have changed what is due. */
  const leaveMemory = () => {
    if (!memoryOpen) return;
    setMemoryOpen(false);
    refreshDue();
  };
  const openGraph = (scope: string | undefined) => {
    leaveMemory();
    setGraphScope(scope);
  };
  const showPane = (next: Pane) => {
    leaveMemory();
    setGraphScope(undefined);
    setPane(next);
  };

  const active = sessions.find((s) => s.id === activeId);
  // The session whose deletion is being confirmed. Lives here so the dialog outlasts the mobile sidebar.
  const [deleting, setDeleting] = useState<Session>();
  const deleted = (session: Session) => {
    setDeleting(undefined);
    // A roadmap's courses are kept, detached from it (ADR-019): they move back into the chronological list.
    const roadmapId = isRoadmapSession(session) ? session.roadmapId : undefined;
    setSessions((prev) =>
      prev.filter((s) => s.id !== session.id).map((s) => (roadmapId && s.roadmapId === roadmapId ? { ...s, roadmapId: null, roadmapNodeId: null } : s)),
    );
    delete sessionDrafts.current[session.id];
    if (start?.sessionId === session.id) setStart(undefined);
    if (activeId === session.id) setPane({ kind: "start" });
  };
  // Lives here because the mobile sidebar unmounts its content when closed, and the theme must keep following the OS.
  const [theme, setTheme] = useTheme();
  // Lives here for the same reason: it has to stay open after the mobile sidebar closes.
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [importsOpen, setImportsOpen] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  useEffect(() => {
    const show = () => setSettingsOpen(true);
    const showUsage = () => {
      setSettingsOpen(false);
      setUsageOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS, show);
    window.addEventListener(OPEN_USAGE, showUsage);
    return () => {
      window.removeEventListener(OPEN_SETTINGS, show);
      window.removeEventListener(OPEN_USAGE, showUsage);
    };
  }, []);
  // With no API key anywhere, the providers panel opens as first-run setup (ADR-013).
  const [firstRun, setFirstRun] = useState(false);
  useEffect(() => {
    if (!token) return;
    void getProviderKeys().then((result) => {
      if (result.ok && !hasAnyKey(result.value)) {
        setFirstRun(true);
        setProvidersOpen(true);
      }
    });
  }, []);

  return (
    <SidebarProvider>
      <SessionSidebar
        sessions={sessions}
        activeId={graphScope || memoryOpen ? undefined : activeId}
        theme={theme}
        onThemeChange={setTheme}
        drafting={!graphScope && !memoryOpen && pane.kind === "draft"}
        conceptGraphOpen={!memoryOpen && graphScope === ALL_CONCEPTS}
        memoryOpen={memoryOpen}
        onSelect={(id) => showPane({ kind: "session", id })}
        onDelete={setDeleting}
        onRenamed={(renamed) => setSessions((prev) => prev.map((s) => (s.id === renamed.id ? { ...s, title: renamed.title } : s)))}
        onNew={() => {
          leaveMemory();
          setGraphScope(undefined);
          openDraft();
        }}
        onNewCourse={() => showPane({ kind: "start" })}
        onOpenMemory={() => {
          setGraphScope(undefined);
          setMemoryOpen(true);
        }}
        dueCount={dueCount}
        onOpenConceptGraph={() => openGraph(ALL_CONCEPTS)}
        onOpenSources={() => setSourcesOpen(true)}
        onOpenImports={() => setImportsOpen(true)}
        onOpenProviders={() => setProvidersOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenUsage={() => setUsageOpen(true)}
      />
      <SourcesPanel
        open={sourcesOpen}
        onOpenChange={setSourcesOpen}
        activeSessionId={activeId}
        onLibraryChanged={() => notifyDocumentsChanged(activeId)}
      />
      <ImportsPanel open={importsOpen} onOpenChange={setImportsOpen} onOpenGraph={openGraph} />
      <ProvidersPanel open={providersOpen} onOpenChange={setProvidersOpen} firstRun={firstRun} />
      <SettingsPanel open={settingsOpen} onOpenChange={setSettingsOpen} />
      <UsagePanel open={usageOpen} onOpenChange={setUsageOpen} />
      <ChatGptWelcome />
      <DeleteSessionDialog session={deleting} onClose={() => setDeleting(undefined)} onDeleted={deleted} />
      <SidebarInset className="h-dvh min-w-0 overflow-hidden">
        <header className="flex h-13 shrink-0 items-center gap-2 border-b px-3">
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 data-[orientation=vertical]:h-4" />
          <h1 className="truncate text-base font-medium outline-none" tabIndex={graphScope ? -1 : undefined} data-notes-graph-start={graphScope ? "" : undefined}>
            {memoryOpen ? "Memory" : graphScope === ALL_CONCEPTS ? "Concept graph" : graphScope ? "Notes graph" : (active?.title ?? (pane.kind === "draft" ? "New session" : "Mivra"))}
          </h1>
        </header>
        {!token ? (
          <Notice error>No API token found. Start the server, then reload this page.</Notice>
        ) : memoryOpen ? (
          <MemoryPanel
            onOpenCourse={(id) => showPane({ kind: "session", id })}
            onStartReview={(session, message) => {
              leaveMemory();
              setGraphScope(undefined);
              openStarted(session, { message });
            }}
            onLeave={() => showPane({ kind: "start" })}
            onDueTotal={setDueCount}
          />
        ) : graphScope ? (
          <NotesGraph importId={graphScope} onScopeChange={setGraphScope} />
        ) : error ? (
          <Notice error>{error}</Notice>
        ) : activeId ? (
          <SessionView
            key={activeId}
            sessionId={activeId}
            course={Boolean(active?.courseId)}
            roadmap={active ? isRoadmapSession(active) : false}
            linkedCoursesKey={
              active && isRoadmapSession(active)
                ? sessions.filter((s) => s.courseId && s.roadmapId === active.roadmapId).map((s) => `${s.id}:${s.title}`).sort().join("|")
                : undefined
            }
            linkableCourses={sessions.flatMap((s) => (s.courseId && !s.roadmapNodeId ? [{ courseId: s.courseId, title: s.title, icon: s.icon }] : []))}
            roadmapTitle={
              active?.courseId && active.roadmapId
                ? sessions.find((s) => isRoadmapSession(s) && s.roadmapId === active.roadmapId)?.title
                : undefined
            }
            onOpenSession={(id) => showPane({ kind: "session", id })}
            onStartedCourse={startedCourse}
            start={start?.sessionId === activeId ? start : undefined}
            onStartUsed={() => setStart(undefined)}
            getDraft={() => sessionDrafts.current[activeId] ?? ""}
            onDraftChange={(text) => {
              if (text) sessionDrafts.current[activeId] = text;
              else delete sessionDrafts.current[activeId];
            }}
            onReply={refreshSessions}
          />
        ) : pane.kind === "draft" ? (
          <DraftChat text={draftText} onTextChange={setDraftText} focus={draftFocus} onSaved={savedDraft} />
        ) : (
          <StartCourseForm
            onStarted={startedCourse}
            onFreeChat={openDraft}
            getDraft={() => coursePlanDraft.current}
            onDraftChange={(draft) => {
              coursePlanDraft.current = draft;
            }}
          />
        )}
      </SidebarInset>
    </SidebarProvider>
  );
}

function Notice({ error, children }: { error?: boolean; children: ReactNode }) {
  return <p className={cn("m-auto p-6 text-center", error ? "text-destructive" : "text-muted-foreground")}>{children}</p>;
}

function SessionSidebar({
  sessions,
  activeId,
  drafting,
  conceptGraphOpen,
  memoryOpen,
  theme,
  onThemeChange,
  onSelect,
  onDelete,
  onRenamed,
  onNew,
  onNewCourse,
  onOpenMemory,
  dueCount,
  onOpenConceptGraph,
  onOpenSources,
  onOpenImports,
  onOpenProviders,
  onOpenSettings,
  onOpenUsage,
}: {
  sessions: Session[];
  activeId: string | undefined;
  /** A draft is open, which New session stands for until it's saved. */
  drafting: boolean;
  conceptGraphOpen: boolean;
  /** The Memory screen is showing. */
  memoryOpen: boolean;
  theme: ThemeChoice;
  onThemeChange: (theme: ThemeChoice) => void;
  onSelect: (id: string) => void;
  onDelete: (session: Session) => void;
  /** A session was renamed; the sidebar and the header take the new title from here. */
  onRenamed: (session: Session) => void;
  onNew: () => void;
  onNewCourse: () => void;
  onOpenMemory: () => void;
  /** Concepts due for review, shown beside Memory. */
  dueCount: number;
  onOpenConceptGraph: () => void;
  onOpenSources: () => void;
  onOpenImports: () => void;
  onOpenProviders: () => void;
  onOpenSettings: () => void;
  onOpenUsage: () => void;
}) {
  const { isMobile, setOpenMobile, state: sidebarState } = useSidebar();
  // The entry whose title is being edited in place.
  const [renamingId, setRenamingId] = useState<string>();
  const doneRenaming = (id: string) => {
    setRenamingId(undefined);
    // Give focus back to the entry, which replaces the field once this renders.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"]`)?.focus());
  };
  // On mobile the sidebar is an overlay, so close it once the choice is made.
  const closeOnMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const select = (id: string) => {
    onSelect(id);
    closeOnMobile();
  };
  // Roadmaps group the courses linked to their nodes (ADR-019), placed by the latest activity across them.
  const entries = useMemo(() => sidebarEntries(sessions), [sessions]);
  const autoOpen = useMemo(() => autoExpandedRoadmaps(entries, activeId), [entries, activeId]);
  // Groups the learner opened or closed by hand, by roadmap id; the rest follow `autoOpen`.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // Opening a course always shows it: its group drops any earlier choice to stay closed. Only on opening, so folding
  // the group afterwards sticks through later refreshes of the list.
  const revealed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (revealed.current === activeId) return;
    const holder = entries.find((e) => e.kind === "roadmap" && e.courses.some((c) => c.id === activeId));
    if (holder?.kind !== "roadmap") {
      // Not listed yet (say, just started): try again once the list has it.
      if (!entries.some((e) => e.id === activeId)) return;
      revealed.current = activeId;
      return;
    }
    revealed.current = activeId;
    setExpanded((prev) => {
      if (prev[holder.roadmapId] !== false) return prev;
      const next = { ...prev };
      delete next[holder.roadmapId];
      return next;
    });
  }, [activeId, entries]);

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex items-center gap-2 p-1">
          <div className="bg-sidebar-primary text-sidebar-primary-foreground font-heading grid size-6 shrink-0 place-items-center rounded-md text-sm font-semibold">
            M
          </div>
          <span className="font-heading truncate text-base font-semibold group-data-[collapsible=icon]:hidden">Mivra</span>
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              variant="outline"
              tooltip="New session"
              isActive={drafting}
              onClick={() => {
                onNew();
                closeOnMobile();
              }}
            >
              <Plus />
              <span>New session</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="New course"
              onClick={() => {
                onNewCourse();
                closeOnMobile();
              }}
            >
              <GraduationCap />
              <span>New course</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {groupSessions(entries).map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarMenu>
              {group.sessions.map((entry) => {
                const s = entry.session;
                if (entry.kind === "session") {
                  return (
                    <SidebarMenuItem key={s.id}>
                      {renamingId === s.id ? (
                        <SessionTitleEditor session={s} onRenamed={onRenamed} onDone={() => doneRenaming(s.id)} />
                      ) : (
                        <>
                          <SidebarMenuButton data-session-id={s.id} isActive={s.id === activeId} tooltip={s.title} onClick={() => select(s.id)}>
                            {s.courseId ? <CourseIcon icon={s.icon} aria-label="Course" /> : <MessageSquare />}
                            <span>{s.title}</span>
                          </SidebarMenuButton>
                          <SessionMenu onRename={() => setRenamingId(s.id)} onDelete={() => onDelete(s)} />
                        </>
                      )}
                    </SidebarMenuItem>
                  );
                }
                const open = expanded[entry.roadmapId] ?? autoOpen.has(entry.roadmapId);
                // A collapsed group still shows where the learner is.
                const holdsActive = s.id === activeId || ((!open || (sidebarState === "collapsed" && !isMobile)) && entry.courses.some((c) => c.id === activeId));
                return (
                  <Collapsible
                    key={s.id}
                    asChild
                    open={open}
                    onOpenChange={(next) => setExpanded((prev) => ({ ...prev, [entry.roadmapId]: next }))}
                  >
                    <SidebarMenuItem data-roadmap-id={entry.roadmapId}>
                      {renamingId === s.id ? (
                        <SessionTitleEditor session={s} onRenamed={onRenamed} onDone={() => doneRenaming(s.id)} />
                      ) : (
                        <>
                          {/* Opens the roadmap page, also when the sidebar is collapsed to icons and its courses are hidden. */}
                          <SidebarMenuButton
                            data-session-id={s.id}
                            isActive={holdsActive}
                            tooltip={s.title}
                            className={cn(entry.courses.length > 0 && "group-has-data-[sidebar=menu-action]/menu-item:pr-14")}
                            onClick={() => select(s.id)}
                          >
                            <Route aria-label="Roadmap" />
                            <span>{s.title}</span>
                          </SidebarMenuButton>
                          {entry.courses.length > 0 && (
                            <CollapsibleTrigger asChild>
                              <SidebarMenuAction
                                className="right-7 data-[state=open]:rotate-90"
                                aria-label={`${open ? "Hide" : "Show"} courses in ${s.title}`}
                              >
                                <ChevronRight />
                              </SidebarMenuAction>
                            </CollapsibleTrigger>
                          )}
                          <SessionMenu onRename={() => setRenamingId(s.id)} onDelete={() => onDelete(s)} />
                        </>
                      )}
                      {entry.courses.length > 0 && (
                        <CollapsibleContent>
                          <SidebarMenuSub aria-label={`Courses in ${s.title}`}>
                            {entry.courses.map((c) => (
                              <SidebarMenuSubItem key={c.id}>
                                {renamingId === c.id ? (
                                  <SessionTitleEditor session={c} onRenamed={onRenamed} onDone={() => doneRenaming(c.id)} />
                                ) : (
                                  <>
                                    <SidebarMenuSubButton asChild isActive={c.id === activeId}>
                                      <button type="button" data-session-id={c.id} className="w-full pr-7 text-left" onClick={() => select(c.id)}>
                                        <CourseIcon icon={c.icon} aria-label="Course" />
                                        <span>{c.title}</span>
                                      </button>
                                    </SidebarMenuSubButton>
                                    <SessionMenu sub onRename={() => setRenamingId(c.id)} onDelete={() => onDelete(c)} />
                                  </>
                                )}
                              </SidebarMenuSubItem>
                            ))}
                          </SidebarMenuSub>
                        </CollapsibleContent>
                      )}
                    </SidebarMenuItem>
                  </Collapsible>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Memory"
              data-memory-trigger
              isActive={memoryOpen}
              aria-current={memoryOpen ? "page" : undefined}
              onClick={() => {
                onOpenMemory();
                closeOnMobile();
              }}
            >
              <Brain />
              <span>Memory</span>
            </SidebarMenuButton>
            {dueCount > 0 && (
              <SidebarMenuBadge className="text-muted-foreground" data-testid="due-count">
                {dueCount > 99 ? "99+" : dueCount}
                <span className="sr-only"> due for review</span>
              </SidebarMenuBadge>
            )}
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Concept graph"
              data-concept-graph-trigger
              isActive={conceptGraphOpen}
              onClick={() => {
                onOpenConceptGraph();
                closeOnMobile();
              }}
            >
              <Waypoints />
              <span>Concept graph</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Source library"
              data-sources-trigger
              onClick={() => {
                onOpenSources();
                closeOnMobile();
              }}
            >
              <BookOpen />
              <span>Source library</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Imported notes"
              data-imports-trigger
              onClick={() => {
                onOpenImports();
                closeOnMobile();
              }}
            >
              <Library />
              <span>Imported notes</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Model providers"
              data-providers-trigger
              onClick={() => {
                onOpenProviders();
                closeOnMobile();
              }}
            >
              <KeyRound />
              <span>Model providers</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Settings"
              data-settings-trigger
              onClick={() => {
                onOpenSettings();
                closeOnMobile();
              }}
            >
              <Settings />
              <span>Settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Usage"
              data-usage-trigger
              onClick={() => {
                onOpenUsage();
                closeOnMobile();
              }}
            >
              <BarChart3 />
              <span>Usage</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        <ThemeToggle choice={theme} onChange={onThemeChange} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}

interface SessionProps {
  sessionId: string;
  /** Applied once, as soon as the empty session opens; `onStartUsed` clears it. */
  start?: Omit<SessionStart, "sessionId">;
  onStartUsed: () => void;
  /** Unsent composer text kept by the app across full-pane switches (e.g. Memory). */
  getDraft?: () => string;
  onDraftChange?: (text: string) => void;
  onReply: () => void;
  /** Called whenever the chat settles after a reply, e.g. to pick up a syllabus written in it. */
  onSettled?: () => void;
  /** The lesson open beside the chat, sent with each message so the tutor knows what the learner sees. */
  lessonId?: string;
  /** Text to put in the message box, sent at once if `send`. Applied once; `onPromptUsed` clears it. */
  prompt?: { text: string; send: boolean; nonce: number };
  onPromptUsed?: () => void;
  /** Offers "Add to lesson" on the tutor's replies. */
  onAddToLesson?: (messageId: string) => Promise<string | undefined>;
  /** Folds away a course's placement interview, up to and including this reply (the one that wrote the syllabus). */
  foldThroughMessageId?: string | null;
  /** The message box's placeholder. */
  placeholder?: string;
}

function SessionView({
  course,
  roadmap,
  linkableCourses,
  linkedCoursesKey,
  roadmapTitle,
  onOpenSession,
  onStartedCourse,
  ...props
}: SessionProps & {
  course: boolean;
  roadmap: boolean;
  linkableCourses: LinkableCourse[];
  linkedCoursesKey?: string;
  roadmapTitle?: string;
  onOpenSession: (id: string) => void;
  onStartedCourse: (started: StartedCourse) => void;
}) {
  if (roadmap) {
    return (
      <RoadmapSession
        sessionId={props.sessionId}
        courses={linkableCourses}
        linkedCoursesKey={linkedCoursesKey}
        onChanged={props.onReply}
        onOpenSession={onOpenSession}
        onStartedCourse={onStartedCourse}
        renderChat={(options) => <SessionLoader {...props} {...options} />}
      />
    );
  }
  return course ? (
    <CourseSession {...props} roadmapTitle={roadmapTitle} onOpenRoadmap={onOpenSession} onStartedRoadmap={onStartedCourse} />
  ) : (
    <SessionLoader {...props} />
  );
}

/**
 * A course's session (ADR-011): the placement interview runs as a chat; once the first lesson starts,
 * the lesson is the page and the tutor's chat moves into a drawer.
 */
function CourseSession({
  roadmapTitle,
  onOpenRoadmap,
  onStartedRoadmap,
  ...props
}: SessionProps & {
  roadmapTitle?: string;
  onOpenRoadmap?: (sessionId: string) => void;
  /** Opens a roadmap started from this course's broad goal (ADR-019). */
  onStartedRoadmap?: (started: StartedCourse) => void;
}) {
  const { sessionId } = props;
  const [course, setCourse] = useState<CourseView>();
  const [lessons, setLessons] = useState<CourseLessonsView>();
  // The lesson list has been asked for once. Until then the course can't tell which layout it has, so it waits.
  const [listed, setListed] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [focusSection, setFocusSection] = useState<string>();
  const [tutorOpen, setTutorOpen] = useState(false);
  // When the tutor was last opened. The drawer stays mounted while it slides shut, and Radix dismisses
  // it on the click that follows a press outside it; so a press that began before this (say on Explain,
  // while it was closing) must not close the drawer that press's click has just reopened.
  const openedAt = useRef(0);
  const openTutor = () => {
    openedAt.current = performance.now();
    setTutorOpen(true);
  };
  const [error, setError] = useState<string>();
  const [prompt, setPrompt] = useState<SessionProps["prompt"]>();
  const [openLesson, setOpenLesson] = useState<LessonView>();
  // The section the learner last asked about, where Add to lesson puts the answer.
  const explained = useRef<{ lessonId: string; section: LessonSection } | undefined>(undefined);

  const onReply = useRef(props.onReply);
  onReply.current = props.onReply;
  const wasInterviewing = useRef(false);
  const refresh = useCallback(async () => {
    const found = await getCourse(sessionId);
    if (!found.ok) return setError(found.error);
    // The syllabus may come from an automatic continuation, which doesn't count as a reply here, and it
    // brings the tutor's title and icon for the sidebar and header (#58).
    if (wasInterviewing.current && found.value.status !== "interviewing") onReply.current();
    wasInterviewing.current = found.value.status === "interviewing";
    if (found.value.status === "interviewing") return setCourse(found.value);
    // The course and its lessons render together, so the page settles on its layout at once.
    const list = await listCourseLessons(found.value.id);
    setCourse(found.value);
    if (list.ok) setLessons(list.value);
    setListed(true);
  }, [sessionId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const start = async (topicId: string) => {
    if (!course) return;
    const result = await startLesson(course.id, topicId);
    if (!result.ok) return setError(result.error);
    setSelected(result.value.lesson.id);
    await refresh();
  };

  const lessonId = selected ?? lessons?.currentLessonId ?? undefined;
  // The lesson the learner is on: the first unfinished one, if any.
  const current = lessons?.topics.find((t) => t.lesson && t.lesson.id === lessons.currentLessonId && t.lesson.status !== "finished");
  // Ctrl+K (or ⌘K) opens and closes the tutor beside the lesson.
  useEffect(() => {
    if (!lessonId) return;
    const toggle = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openedAt.current = performance.now();
        setTutorOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [lessonId]);

  // Each prompt gets a new nonce, even after the last was used and cleared: a chat that stayed mounted
  // (the drawer reopened as it closed) has applied the last nonce and would skip a repeat of it.
  const promptNonce = useRef(0);
  const ask = (text: string, send: boolean) => {
    setPrompt({ text, send, nonce: ++promptNonce.current });
    openTutor();
  };
  const addAnswer = async (messageId: string) => {
    if (!lessonId) return "No lesson is open.";
    // The section last asked about, if it's still in the open lesson; otherwise the lesson's last section.
    const asked =
      explained.current?.lessonId === lessonId && openLesson?.id === lessonId && openLesson.sections.some((s) => s.id === explained.current!.section.id)
        ? explained.current.section
        : undefined;
    const after = asked ?? (openLesson?.id === lessonId ? openLesson.sections.at(-1) : undefined);
    const result = await addToLesson(lessonId, {
      messageId,
      afterSectionId: after?.id ?? null,
      title: asked ? `More on ${asked.title}`.slice(0, 120) : "From the tutor",
    });
    if (!result.ok) return result.error;
    setOpenLesson(result.value.lesson);
    return undefined;
  };

  // Generation can change the syllabus while the learner reads (ADR-011); the lesson view says so.
  const shownSyllabus = course?.syllabus?.version;
  const lessonSyllabus = openLesson?.syllabusVersion;
  useEffect(() => {
    if (lessonSyllabus && shownSyllabus && lessonSyllabus !== shownSyllabus) void refresh();
  }, [lessonSyllabus, shownSyllabus, refresh]);
  // The open lesson follows its generation; the lesson list doesn't, so it's fetched again when the two
  // disagree (say generating → ready or failed), and the sidebar stops showing it as being written.
  const openStatus = openLesson?.status;
  const listedStatus = openLesson && lessons?.topics.find((t) => t.lesson?.id === openLesson.id)?.lesson?.status;
  useEffect(() => {
    if (openStatus && listedStatus && openStatus !== listedStatus) void refresh();
  }, [openStatus, listedStatus, refresh]);

  const undo = async () => {
    if (!course?.syllabus) return undefined;
    const result = await undoSyllabusChange(course.id, course.syllabus.version);
    if (!result.ok) return result.error;
    await refresh();
    return undefined;
  };

  if (error) return <Notice error>{error}</Notice>;
  if (!course || (course.status !== "interviewing" && !listed)) return null;
  const next = lessons?.topics.find((t) => t.topicId === lessons.nextTopicId);

  const turnIntoRoadmap = async () => {
    const result = await startRoadmap(course.goal);
    if (!result.ok) return result.error;
    onStartedRoadmap?.({ session: result.value.session, goal: course.goal, documentIds: [] });
    return undefined;
  };

  if (!lessonId) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <CourseBar course={course} roadmapTitle={roadmapTitle} onOpenRoadmap={onOpenRoadmap} onTurnIntoRoadmap={onStartedRoadmap ? turnIntoRoadmap : undefined}>
          {next && (
            <Button size="sm" onClick={() => void start(next.topicId)}>
              Start lesson 1
            </Button>
          )}
        </CourseBar>
        <SessionLoader {...props} onSettled={refresh} prompt={prompt} onPromptUsed={() => setPrompt(undefined)} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <CourseBar course={course} roadmapTitle={roadmapTitle} onOpenRoadmap={onOpenRoadmap} onUndo={undo}>
        <Button size="sm" variant="outline" onClick={openTutor} data-tutor-trigger>
          <MessagesSquare aria-hidden /> Tutor
        </Button>
      </CourseBar>
      <div className="flex min-h-0 flex-1">
        {lessons && (
          <aside className="hidden w-60 shrink-0 overflow-y-auto border-r p-3 md:block">
            <TopicList
              lessons={lessons}
              selectedId={lessonId}
              onSelect={(id) => {
                setFocusSection(undefined);
                setSelected(id);
              }}
            />
          </aside>
        )}
        <div className="min-w-0 flex-1 overflow-y-auto" data-testid="lesson-scroll">
          {lessons && (
            <details className="border-b px-4 py-2 md:hidden">
              <summary className="cursor-pointer text-sm font-medium">Lessons</summary>
              <div className="pt-2">
                <TopicList
                  lessons={lessons}
                  selectedId={lessonId}
                  onSelect={(id) => {
                    setFocusSection(undefined);
                    setSelected(id);
                  }}
                />
              </div>
            </details>
          )}
          {current && lessonId !== current.lesson!.id && (
            <div className="bg-muted mx-auto mt-4 flex max-w-3xl flex-wrap items-center gap-2 rounded-lg px-4 py-2 text-sm" role="status">
              <span>You're looking at an earlier lesson.</span>
              <Button
                size="xs"
                variant="outline"
                className="h-auto min-h-6 max-w-full shrink py-1 text-left whitespace-normal"
                onClick={() => {
                  setFocusSection(undefined);
                  setSelected(current.lesson!.id);
                }}
              >
                Back to lesson {lessons!.topics.indexOf(current) + 1}: {current.title}
              </Button>
            </div>
          )}
          <LessonPage
            courseComplete={course.status === "complete"}
            key={lessonId}
            lessonId={lessonId}
            nextTopic={next && { id: next.topicId, title: next.title }}
            onFinished={() => void refresh()}
            onStartNext={start}
            onLoaded={setOpenLesson}
            focusSectionId={focusSection}
            onOpenSection={(id, sectionId) => {
              setSelected(id);
              setFocusSection(sectionId);
            }}
            onExplain={(section) => {
              explained.current = { lessonId, section };
              ask(`Explain "${section.title}"`, true);
            }}
            onChange={(section) => {
              explained.current = undefined;
              ask(`Change "${section.title}": `, false);
            }}
            onPracticeMilestone={(text) => {
              explained.current = undefined;
              ask(text, true);
            }}
          />
        </div>
      </div>
      <Sheet open={tutorOpen} onOpenChange={setTutorOpen}>
        <SheetContent
          className="flex w-full flex-col gap-0 p-0 sm:max-w-lg"
          onPointerDownOutside={(e) => {
            if (e.detail.originalEvent.timeStamp < openedAt.current) e.preventDefault();
          }}
        >
          <SheetHeader className="border-b">
            <SheetTitle className="font-heading">Tutor</SheetTitle>
            <SheetDescription>
              Ask anything and the lesson stays as it is, or ask for a change. <kbd className="text-xs">Ctrl K</kbd> opens and closes this.
            </SheetDescription>
          </SheetHeader>
          <SessionLoader
            {...props}
            onSettled={refresh}
            lessonId={lessonId}
            prompt={prompt}
            onPromptUsed={() => setPrompt(undefined)}
            foldThroughMessageId={course.interviewMessageId}
            placeholder="Ask the tutor…"
            onAddToLesson={openLesson?.status === "ready" ? addAnswer : undefined}
          />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function SessionLoader({ sessionId, onReply, ...props }: SessionProps) {
  // A session this tab has just created (from a draft or a course) has nothing to load yet, so its chat opens
  // at once and sends the first message, rather than leaving a blank page for a round trip on a slow connection.
  const [initial, setInitial] = useState<UIMessage[] | undefined>(() => (props.start ? [] : undefined));
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (initial) return;
    void loadMessages(sessionId).then((result) => (result.ok ? setInitial(result.messages) : setError(result.error)));
    // Loads once per session; `initial` is only read to skip a session that started empty.
  }, [sessionId]);

  if (error) return <Notice error>Couldn't load this session: {error}</Notice>;
  if (!initial) {
    return (
      <div className="text-muted-foreground flex flex-1 items-center justify-center gap-2 text-sm" role="status">
        <Spinner aria-hidden="true" /> Loading the session…
      </div>
    );
  }
  return <Chat sessionId={sessionId} initialMessages={initial} onReply={onReply} {...props} />;
}

function Chat({
  sessionId,
  initialMessages,
  start,
  onStartUsed,
  getDraft,
  onDraftChange,
  onReply,
  onSettled,
  lessonId,
  prompt,
  onPromptUsed,
  onAddToLesson,
  foldThroughMessageId,
  placeholder = "What do you want to learn?",
}: SessionProps & { initialMessages: UIMessage[] }) {
  const [showInterview, setShowInterview] = useState(false);
  const lessonRef = useRef(lessonId);
  lessonRef.current = lessonId;
  const [input, setInputState] = useState(() => start?.input ?? getDraft?.() ?? "");
  const draftChange = useRef(onDraftChange);
  draftChange.current = onDraftChange;
  const setInput = (next: string) => {
    setInputState(next);
    draftChange.current?.(next);
  };
  useEffect(() => {
    if (start?.input) draftChange.current?.(start.input);
  }, [start?.input]);
  const documents = useDocuments(sessionId);
  const modelPicker = useModelPicker();
  const documentsRef = useRef(documents);
  documentsRef.current = documents;
  // Views the learner changed locally (e.g. a graded check), by artifact id. They win over the view in
  // the message part, so the change survives re-renders; a reload gets it from the server instead.
  const [updatedViews, setUpdatedViews] = useState<Record<string, ArtifactView>>({});
  // Immediate container-only scrolling also respects reduced motion on load and during streaming.
  const conversation = useStickToBottom({ initial: "instant", resize: "instant" });
  const stopRequested = useRef(false);
  const messageInput = useRef<HTMLInputElement>(null);
  const [stopError, setStopError] = useState<string>();
  const [continuationFailure, setContinuationFailure] = useState<string>();
  const continuationStopId = useRef<string | undefined>(undefined);
  const continuationResponse = useRef(false);
  const checkVersion = useRef(0);
  const reconnecting = useRef(false);
  const checking = useRef(false);
  const pendingCheck = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const { messages, sendMessage, setMessages, status, error, resumeStream, stop } = useChat({
    id: sessionId,
    experimental_throttle: 50,
    messages: initialMessages,
    transport: new DefaultChatTransport({
      api: `/api/sessions/${sessionId}/chat`,
      headers: authHeaders,
      prepareReconnectToStreamRequest: () => ({ api: `/api/sessions/${sessionId}/continuation` }),
      // Only files ready when Send is pressed travel with this message; extraction may finish later.
      prepareSendMessagesRequest: ({ messages, body }) => ({
        body: { ...body, message: messages.at(-1), ...(lessonRef.current ? { lessonId: lessonRef.current } : {}) },
      }),
      fetch: async (url, options) => {
        const expected = generation.current;
        const response = await fetch(url, options);
        if (options?.method === "GET") {
          continuationStopId.current = response.headers.get("x-mivra-continuation-stop-id") ?? undefined;
          continuationResponse.current = response.status === 200;
          if (continuationResponse.current) pendingCheck.current = false;
          if (response.status === 204) await reconcile(expected);
          checking.current = false;
          const failure = response.headers.get("x-mivra-continuation-error");
          if (failure) {
            setContinuationFailure(failure);
            if (response.status === 204) throw new Error(failure);
          }
        } else if (response.ok) {
          // Bindings come from acceptance on the server, including during a long-running reply.
          await documentsRef.current.refresh();
        }
        return response;
      },
    }),
    onFinish: ({ message, isDisconnect }) => {
      if (reconnecting.current || isDisconnect || !mounted.current) return;
      if (continuationResponse.current) {
        continuationResponse.current = false;
        continuationStopId.current = undefined;
        void reconcile(generation.current);
      } else if (stopRequested.current) {
        // Reconcile with the durable result: Stop may race a naturally completed reply.
        // A late reload must never overwrite a new turn the learner has already sent.
        void loadMessages(sessionId).then((result) => {
          if (result.ok) setMessages((previous) => previous.at(-1)?.id === message.id ? result.messages : previous);
        });
      }
      onReply();
    },
  });

  // A prompt from the lesson or roadmap page: Explain sends at once, Change waits for the learner to finish it.
  const appliedPrompt = useRef(0);
  useEffect(() => {
    if (!prompt || prompt.nonce === appliedPrompt.current) return;
    appliedPrompt.current = prompt.nonce;
    onPromptUsed?.();
    if (prompt.send && !chatState.current.busy) {
      void sendTurnRef.current(prompt.text, []);
    } else {
      setInput(prompt.text);
      requestAnimationFrame(() => messageInput.current?.focus());
    }
  }, [prompt, onPromptUsed]);

  // A new session's start: a course's goal or a draft's text is sent, a draft's file uploaded.
  const started = useRef(false);
  const { upload } = documents;
  useEffect(() => {
    if (!start || started.current || initialMessages.length > 0) return;
    started.current = true;
    onStartUsed();
    if (start.file) void upload(start.file);
    if (start.message) void sendTurnRef.current(start.message, start.documentIds ?? []);
  }, [start, initialMessages.length, onStartUsed, upload]);

  useEffect(() => {
    const scroll = conversation.scrollRef.current;
    if (!scroll) return;
    scroll.dataset.testid = "transcript";
    scroll.tabIndex = 0;
    scroll.setAttribute("aria-label", "Conversation messages");
    // The library escapes wheel input eagerly, but its resize guard can swallow touch/keyboard
    // scroll events during streaming. Use its escape API on upward intent, without cancelling
    // native scrolling or writing scrollTop.
    let touchStart: { x: number; y: number } | undefined;
    const startTouch = (event: TouchEvent) => {
      const touch = event.touches[0];
      touchStart = touch ? { x: touch.clientX, y: touch.clientY } : undefined;
    };
    const moveTouch = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touchStart || !touch || scroll.scrollTop <= 0) return;
      const dy = touch.clientY - touchStart.y;
      if (dy > 8 && dy > Math.abs(touch.clientX - touchStart.x)) conversation.stopScroll();
    };
    const scrollKey = (event: KeyboardEvent) => {
      if (event.target === scroll && (["ArrowUp", "PageUp", "Home"].includes(event.key) || (event.key === " " && event.shiftKey))) {
        conversation.stopScroll();
      }
    };
    scroll.addEventListener("touchstart", startTouch, { passive: true });
    scroll.addEventListener("touchmove", moveTouch, { passive: true });
    scroll.addEventListener("keydown", scrollKey);
    return () => {
      scroll.removeEventListener("touchstart", startTouch);
      scroll.removeEventListener("touchmove", moveTouch);
      scroll.removeEventListener("keydown", scrollKey);
    };
  }, [conversation.scrollRef, conversation.stopScroll]);

  useEffect(() => {
    // An artifact interaction pauses following before its layout changes. If it still fits at the
    // bottom afterwards, re-arm following without moving it; the continuation can then grow normally.
    const frame = requestAnimationFrame(() => {
      const scroll = conversation.scrollRef.current;
      if (scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 1) {
        void conversation.scrollToBottom("instant");
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [updatedViews, conversation.scrollRef, conversation.scrollToBottom]);

  // The SDK replays chunks into its normal state, including reasoning, artifacts and errors.
  // Focus/visibility deliberately replace a possibly stalled subscription; only the Stop endpoint
  // cancels the server-owned run. There is no idle timer or periodic fallback.
  const busy = status === "submitted" || status === "streaming";
  // A syllabus is written during a reply, often an automatic one, so tell the course whenever the chat
  // settles or the transcript is reconciled with the server.
  const settled = useRef(onSettled);
  settled.current = onSettled;
  useEffect(() => {
    if (!busy) settled.current?.();
  }, [busy, messages.length]);
  const chatState = useRef({ busy, resumeStream, stop });
  chatState.current = { busy, resumeStream, stop };
  async function reconcile(expected: number) {
    const result = await loadMessages(sessionId);
    if (result.ok && mounted.current && generation.current === expected) setMessages(result.messages);
  }
  const checkContinuation = async (afterAnswer = false) => {
    if (checking.current) {
      // A saved answer can overtake an older empty check. Replay that trigger after it settles.
      if (afterAnswer) pendingCheck.current = true;
      return;
    }
    if (chatState.current.busy && !continuationStopId.current) return;
    checking.current = true;
    const version = ++checkVersion.current;
    const expected = generation.current;
    try {
      if (continuationStopId.current) {
        reconnecting.current = true;
        await chatState.current.stop();
        reconnecting.current = false;
      }
      if (!mounted.current || generation.current !== expected) return;
      checking.current = true;
      stopRequested.current = false;
      await chatState.current.resumeStream();
    } finally {
      if (checkVersion.current === version) {
        checking.current = false;
        if (pendingCheck.current && mounted.current) {
          pendingCheck.current = false;
          void checkRef.current();
        }
      }
      reconnecting.current = false;
    }
  };
  const checkRef = useRef(checkContinuation);
  checkRef.current = checkContinuation;
  // A session opened to send a message immediately (a new course/draft's first message, or an
  // Explain prompt opening the tutor drawer) has no continuation to check on mount, and checking
  // would race that send: resuming replaces the SDK's active request before its status says busy,
  // and its 204 reconciliation can overwrite the newly appended user message.
  const sendsFirst = useRef(Boolean((start?.message && initialMessages.length === 0) || prompt?.send));
  useEffect(() => {
    mounted.current = true;
    const check = () => { if (document.visibilityState === "visible") void checkRef.current(); };
    if (!sendsFirst.current) check();
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      mounted.current = false;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const refreshViews = async () => {
    const result = await loadMessages(sessionId);
    if (result.ok) setUpdatedViews((prev) => mergeViews(prev, artifactViewsIn(result.messages)));
    // The attempt may have succeeded even when its response was lost.
    void checkContinuation(true);
  };
  const sendTurn = async (text: string, documentIds: string[]) => {
    stopRequested.current = false;
    setStopError(undefined);
    setContinuationFailure(undefined);
    const expected = ++generation.current;
    checkVersion.current++;
    pendingCheck.current = false;
    // An idle resume check can still be in flight when a turn is sent.
    reconnecting.current = true;
    await chatState.current.stop();
    if (!mounted.current || generation.current !== expected) return false;
    checking.current = false;
    reconnecting.current = false;
    continuationResponse.current = false;
    continuationStopId.current = undefined;
    void conversation.scrollToBottom("instant");
    void sendMessage({ text }, { body: { documentIds } });
    return true;
  };
  const sendTurnRef = useRef(sendTurn);
  sendTurnRef.current = sendTurn;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || busy) return;
    const documentIds = documents.documents.filter(d => d.messageId === null).map(d => d.id);
    if (await sendTurn(text, documentIds)) setInput("");
  };

  // Messages up to the reply that wrote the syllabus are the placement interview (-1: nothing to fold).
  const interviewEnd = foldThroughMessageId ? messages.findIndex((m) => m.id === foldThroughMessageId) : -1;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Conversation aria-busy={busy} instance={conversation} initial="instant" resize="instant" className="min-h-0 min-w-0">
        {/* Positioned, so sr-only artifact text cannot stretch or scroll the outer interface. */}
        <ConversationContent className="relative mx-auto max-w-3xl gap-5 px-4 py-6 leading-relaxed"
          scrollClassName="overflow-y-auto overscroll-contain [scrollbar-gutter:auto]!"
          onPointerDownCapture={(e) => {
            if ((e.target as HTMLElement).closest("button, input, [role=button]")) conversation.stopScroll();
          }}
          onKeyDownCapture={(e) => {
            if (e.key !== "Tab" && (e.target as HTMLElement).closest("button, input, [role=region]")) conversation.stopScroll();
          }}>

          {messages.length === 0 && !busy && <ChatWelcome />}
          {interviewEnd >= 0 && !showInterview && (
            <Button variant="ghost" size="sm" className="text-muted-foreground self-center" onClick={() => setShowInterview(true)}>
              Show the placement interview
            </Button>
          )}
          {messages.map((m, mi) => (!showInterview && mi <= interviewEnd) ? null : (
            <div
              key={m.id}
              data-message-id={m.id}
              data-message-role={m.role}
              className={cn(
                "flex min-w-0 flex-col gap-3",
                m.role === "user" && "bg-sunken text-foreground max-w-[min(80%,34rem)] self-end rounded-2xl rounded-br-sm px-4 py-2.5 leading-relaxed whitespace-pre-wrap wrap-anywhere",
              )}
            >
              {m.role === "user" && <DocumentChips documents={documents} messageId={m.id} />}
              {m.role === "assistant" && m.parts.some((p) => p.type === "reasoning" && p.text.length > 0) && (
                <ChainOfThought defaultOpen={false}>
                  <ChainOfThoughtHeader>
                    Thinking
                    {isReplyInProgress(status, mi, messages.length) && m.parts.some((p) => p.type === "reasoning" && p.state === "streaming") &&
                      <span className="ml-2 text-xs">In progress…</span>}
                  </ChainOfThoughtHeader>
                  <ChainOfThoughtContent>
                    {m.parts.map((part, index) => part.type === "reasoning" && (
                      <ChainOfThoughtStep key={index} label={<span className="whitespace-pre-wrap">{part.text}</span>}
                        status={isReplyInProgress(status, mi, messages.length) && part.state === "streaming" ? "active" : "complete"} />
                    ))}
                  </ChainOfThoughtContent>
                </ChainOfThought>
              )}
              {m.parts.map((part, i) => {
                if (part.type === "text") return m.role === "user" ? <p key={i}>{part.text}</p> : <MathText key={i} text={part.text} citations />;
                if (part.type === "data-artifact") {
                  return (
                    <ArtifactPart
                      key={part.id ?? i}
                      data={artifactData(part, updatedViews)}
                      replyInProgress={isReplyInProgress(status, mi, messages.length)}
                      onUpdate={(view) => {
                        setUpdatedViews((prev) => mergeViews(prev, { [view.id]: view }));
                        void checkContinuation(true);
                      }}
                      onRefresh={refreshViews}
                    />
                  );
                }
                return null;
              })}
              {m.role === "assistant" && typeof (m.metadata as { model?: unknown } | undefined)?.model === "string" && (
                <p className="text-muted-foreground text-xs" data-reply-model>
                  {modelLabel((m.metadata as { model: string }).model, modelPicker.view?.models, modelPicker.view?.providers)}
                </p>
              )}
              {onAddToLesson && m.role === "assistant" && mi > interviewEnd && !isReplyInProgress(status, mi, messages.length) && m.parts.some((p) => p.type === "text" && p.text.trim()) && (
                <AddToLessonButton onAdd={() => onAddToLesson(m.id)} />
              )}
            </div>
          ))}
          {status === "submitted" && <p className="text-muted-foreground flex items-center gap-2" role="status"><Spinner aria-hidden="true" /> Thinking…</p>}
          {stopError && <p className="text-destructive">{stopError}</p>}
          {(error || continuationFailure) &&
            ((error ? readableError(error) : continuationFailure) === CHATGPT_USAGE_LIMIT_ERROR ? (
              <UsageLimitNotice />
            ) : (
              <p className="text-destructive">{error ? readableError(error) : continuationFailure}</p>
            ))}
        </ConversationContent>
        <ConversationScrollButton aria-label="Scroll to bottom" onClick={() => void conversation.scrollToBottom("instant")} />
      </Conversation>
      <Composer
        documents={documents}
        input={input}
        onInputChange={setInput}
        onSubmit={submit}
        inputRef={messageInput}
        placeholder={placeholder}
        modelPicker={modelPicker}
        action={busy ? (
          <Button type="button" variant="secondary" onClick={async (event) => {
            const stopButton = event.currentTarget;
            const restoreFocus = document.activeElement === stopButton;
            try {
              if (stopRequested.current) return;
              stopRequested.current = true;
              const messageId = continuationStopId.current ?? messages.findLast((message) => message.role === "user")?.id;
              if (!messageId) return;
              const result = await api.sessions[":id"].stop.$post({ param: { id: sessionId }, json: { messageId } });
              // Disabling Send can blur Stop before this request resolves. Restore only
              // its focus, and leave any element the learner moved to alone.
              if (result.ok && restoreFocus && (document.activeElement === stopButton || document.activeElement === document.body)) {
                messageInput.current?.focus();
              }
              if (!result.ok) stopRequested.current = false;
              if (!result.ok) setStopError("Couldn’t stop the reply. Try again.");
            } catch { stopRequested.current = false; setStopError("Couldn’t stop the reply. Try again."); }
          }}>Stop</Button>
        ) : (
          <Button type="submit" disabled={!input.trim()}>Send</Button>
        )}
      />
    </div>
  );
}

function ChatWelcome() {
  return (
    <Empty className="my-auto">
      <EmptyHeader>
        <EmptyMedia variant="icon"><MessagesSquare aria-hidden="true" /></EmptyMedia>
        <EmptyTitle>Start a conversation</EmptyTitle>
        <EmptyDescription>Ask a question, explore a concept or attach course notes to learn from.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** The message box, attachments and model picker under a chat. `action` is its Send or Stop button. */
function Composer({
  documents,
  input,
  onInputChange,
  onSubmit,
  inputRef,
  placeholder,
  modelPicker,
  action,
  disabled,
}: {
  documents: Documents;
  input: string;
  onInputChange: (text: string) => void;
  onSubmit: (e: FormEvent) => void;
  inputRef: Ref<HTMLInputElement>;
  placeholder: string;
  modelPicker: ModelPickerState;
  action: ReactNode;
  disabled?: boolean;
}) {
  return (
    <form onSubmit={onSubmit} className="bg-background border-t">
      <DocumentChips documents={documents} />
      <div className="mx-auto w-full max-w-3xl p-3">
        <InputGroup className="bg-card dark:bg-card border-border-strong shadow-paper h-auto min-h-11 rounded-xl" aria-label="Message composer">
          <InputGroupAddon align="inline-start">
            <AttachButton documents={documents} />
            <LibraryAttachButton documents={documents} />
          </InputGroupAddon>
          <InputGroupInput
            ref={inputRef}
            value={input}
            onChange={(e) => onInputChange(e.target.value)}
            placeholder={placeholder}
            aria-label="Message"
            enterKeyHint="send"
            readOnly={disabled}
            autoFocus
          />
          <InputGroupAddon align="inline-end">{action}</InputGroupAddon>
        </InputGroup>
      </div>
      <div className="mx-auto flex max-w-3xl px-3 pb-2">
        <ModelPicker state={modelPicker} />
      </div>
    </form>
  );
}

/**
 * A chat not saved yet (#55). Sending it, or attaching a file, creates the session and hands over to it;
 * until then the server has nothing, so leaving it adds no empty session to the sidebar.
 */
function DraftChat({
  text,
  onTextChange,
  focus,
  onSaved,
}: {
  text: string;
  onTextChange: (text: string) => void;
  /** Focuses the message box whenever it changes, e.g. when New session is clicked again. */
  focus: number;
  onSaved: (session: Session, start: Omit<SessionStart, "sessionId">) => void;
}) {
  // The model and effort are app-wide (ADR-012), so the one chosen here answers the first message.
  const modelPicker = useModelPicker();
  const input = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState<{ file?: string }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    input.current?.focus();
  }, [focus]);

  const save = async (start: Omit<SessionStart, "sessionId">, file?: string) => {
    if (saving) return;
    setSaving({ file });
    setError(undefined);
    const result = await createSession();
    setSaving(undefined);
    if (!result.ok) return setError(result.error);
    onSaved(result.value, start);
  };

  // Stands in for the session's documents: a file or source creates the session, which then attaches it.
  const documents: Documents = {
    documents: [],
    uploading: saving?.file,
    error,
    upload: (file) => save({ file, input: text }, file.name),
    attachFromLibrary: async (documentId) => {
      const created = await createSession();
      if (!created.ok) return created.error;
      const attached = await attachLibraryDocument(created.value.id, documentId);
      if (!attached.ok) {
        await deleteSession(created.value.id);
        return attached.error;
      }
      onSaved(created.value, { input: text });
      return undefined;
    },
    pasteText: async (input) => {
      const created = await createSession();
      if (!created.ok) return created.error;
      const attached = await createSessionTextDocument(created.value.id, input);
      if (!attached.ok) {
        await deleteSession(created.value.id);
        return attached.error;
      }
      onSaved(created.value, { input: text });
      return undefined;
    },
    remove: async () => {},
    refresh: async () => {},
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col overflow-y-auto p-4">
        <ChatWelcome />
        {saving && !saving.file && (
          <p className="text-muted-foreground flex items-center gap-2" role="status">
            <Spinner aria-hidden="true" /> Thinking…
          </p>
        )}
      </div>
      <Composer
        documents={documents}
        input={text}
        onInputChange={onTextChange}
        onSubmit={(e) => {
          e.preventDefault();
          const message = text.trim();
          if (message) void save({ message });
        }}
        inputRef={input}
        placeholder="What do you want to learn?"
        modelPicker={modelPicker}
        disabled={saving !== undefined}
        action={<Button type="submit" disabled={!text.trim() || saving !== undefined}>Send</Button>}
      />
    </div>
  );
}

/** Keeps one tutor answer as a section of the open lesson. */
function AddToLessonButton({ onAdd }: { onAdd: () => Promise<string | undefined> }) {
  const [state, setState] = useState<"idle" | "adding" | "added">("idle");
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="outline"
        size="xs"
        className="self-start"
        disabled={state !== "idle"}
        onClick={async () => {
          setState("adding");
          setError(undefined);
          const failure = await onAdd();
          setError(failure);
          setState(failure ? "idle" : "added");
        }}
      >
        <SquarePlus aria-hidden /> {state === "added" ? "Added to lesson" : "Add to lesson"}
      </Button>
      {error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  );
}

/** The transport surfaces the raw response body; unwrap the server's `{ error }` JSON when present. */
function readableError(error: Error): string {
  try {
    const body = JSON.parse(error.message) as { error?: string };
    if (body.error) return body.error;
  } catch {
    // Not JSON.
  }
  return error.message;
}
