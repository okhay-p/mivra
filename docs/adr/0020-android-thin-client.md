---
status: accepted
date: 16 December 2026
---

# ADR-020: Native Android thin client (Material 3 Expressive, QR pairing, offline reading)

**Context:** ADR-001 separates server logic from client presentation so additional devices (such as mobile) can connect to a running Mivra server without syncing databases between devices. ADR-003 put the web UI first and left mobile clients unplanned. Learners want a native Android app with Material 3 Expressive UI for reading lessons, chatting, and reviewing on the go—including offline reading—without dragging WebViews into a scrollable chat UI or maintaining bidirectional offline sync.

**Options:**
- Client stack: (A) PWA / Capacitor wrapping `packages/web`; (B) React Native / Expo; (C) Native Kotlin + Jetpack Compose + Material 3 Expressive thin client.
- Complex visualizations & math: (1) WebView fallback inside Compose; (2) 100% native Compose (`Canvas` + native LaTeX) with `code_exercise` desktop-only.
- Offline support: (i) Online-only; (ii) Bidirectional offline sync; (iii) Read-only Room cache with all mutations disabled when offline.

**Decision:** (C), (2), and (iii).

### Repo layout and stack
- **Location:** `apps/android` in this monorepo, outside pnpm workspaces so Node builds, typecheck and JS tests are unaffected. It uses its own Gradle build and a separate Android CI workflow.
- **UI & theme:** Kotlin + Jetpack Compose + **Material 3 Expressive** (`androidx.compose.material3` 1.4+, `MaterialExpressiveTheme`, `MotionScheme.expressive()` spring physics, and expressive components such as `LoadingIndicator`, `FloatingToolbar`, and `ButtonGroup`, `minSdk = 29`). Uses **Android Dynamic Color (Material You)** by default on Android 12+ (with a Material 3 Paper & Amber fallback on Android 10–11), while keeping semantic success/destructive colors for grading (ADR-008).
- **Networking & models:** OkHttp (with `okhttp-sse` for `/api/sessions/{id}/chat` Vercel AI SDK `UIMessage` streaming) and `kotlinx.serialization`. Kotlin `ArtifactView` and `UIMessage` models are hand-written sealed classes (cleaner than OpenAPI codegen for discriminated unions), checked in CI against JSON fixtures exported from `@mivra/protocol`.

### Server pairing and transport
- **Thin client to existing server:** Connects to a running Mivra server (npm or Docker, ADR-013) over HTTPS (e.g. Tailscale Serve) using `MIVRA_ALLOWED_HOSTS` and `Authorization: Bearer <token>`.
- **QR code pairing:** The web Settings UI shows a QR code encoding `{ url, token }` using the existing `auth-token` in v1. Because `localhost` is unreachable from a phone, the QR dialog selects from `MIVRA_ALLOWED_HOSTS` or lets the user enter their reachable server URL. The Android app stores the URL and token in Android Keystore + `DataStore`.
- **Host security unchanged:** API key editing stays loopback-only on the host (ADR-013); remote ChatGPT sign-in remains available via the server's paste-callback flow (ADR-015).

### Native rendering (no WebView)
- **No WebView:** Every screen and artifact renders natively in Compose so chat scrolling, theming, memory use and offline rendering stay clean and predictable.
- **Math:** LaTeX (`$...$` and `$$...$$`) renders natively and offline via JLaTeXMath (`ImageBitmap` + `InlineTextContent` in `AnnotatedString`), falling back to styled monospace TeX if an unsupported macro fails to parse.
- **`code_exercise` desktop-only:** Code exercises (QuickJS / Pyodide WASM, ADR-016) are shown read-only on Android with a "Solve on desktop" chip, avoiding embedded JS/Python runtimes on mobile.
- **Forward compatibility:** Unknown artifact kinds render a fallback card ("Not supported in this Android version — open on web") so newer servers never crash older APKs.

### Offline reading (read-only cache)
- **Local cache:** A Room (SQLite) read-through cache stores courses, syllabi, lessons (frozen lessons cache indefinitely), sessions, messages, `ArtifactView` payloads, notes, memory summaries, and flashcards.
- **Cache triggers:** Items cache automatically when visited, plus an explicit **"Download course for offline"** action pre-fetches a full course's lessons, flashcards, and notes.
- **Mutations disabled offline:** When the device has no network or `/api/health` is unreachable, the app shows an offline indicator and disables all write actions (chat send, quiz/placement submission, lesson generation, flashcard rating, milestone disputes). Reading lessons, browsing cached chats, stepping through traces/walkthroughs/worked steps, and flipping cached flashcards work fully offline.

### Staged delivery and distribution
- **Distribution:** Signed APK published on GitHub Releases (installable directly or via Obtainium).
- **v1:** QR pairing, Courses & Lessons, Streaming Chat (Markdown + JLaTeXMath), Due Reviews, native M3 artifacts (`flashcard_deck`, `multiple_choice`, `placement_question`, `interview_context`, `worked_steps`, `table`, `algorithm_trace`, `code_walkthrough`, `project_milestone` read-only), Room offline reading + course download, desktop-only `code_exercise`.
- **v2:** Native Compose `Canvas` renderers (`graph`, `set_diagram`, `composition`, `Roadmap`, `NotesGraph`), Android Share Sheet (send PDFs/links to Sources), local notifications for due flashcards, and optional revocable per-device pairing tokens.

**Consequences:** Learners get a fast, native Material 3 Android app with genuine offline reading and zero multi-device sync complexity. Keeping the client in the monorepo keeps protocol changes visible, at the cost of maintaining Kotlin copies of `ArtifactView` renderers alongside `packages/web` (mitigated by protocol JSON fixture tests). Interactive coding exercises (`code_exercise`) and `mivra check` project milestones remain desktop workflows.
