# Canvas Chat Architecture

This document explains how chat works in the canvas workspace. It covers the
shared member chatroom and private canvas assistant histories.

## Purpose

Canvas chat gives members a realtime conversation surface without leaving the
workspace. The same floating window also hosts private AI assistant histories
for the active canvas.

The design goal is to keep UI state, optimistic sends, realtime delivery, and
assistant history in one focused store while keeping server routes authoritative
for access and persistence.

## Scope

| Surface | Purpose | Storage | Realtime |
| --- | --- | --- | --- |
| Member chatroom | Shared text chat for canvas members | `canvas_chat_messages` | Supabase INSERT events |
| Call chat | Ephemeral text chat for the active fullscreen call | None | LiveKit text streams |
| Canvas assistant | Private per-user AI histories for the canvas | `canvas_assistant_threads`, `canvas_assistant_messages` | AI response stream only |

Document-scene AI chat is separate. It belongs to scenes, persists in
`canvas_scene_messages`, and is covered by `SCENES_ARCHITECTURE.md`.

## High-Level Architecture

```mermaid
flowchart TD
  Workspace[CanvasWorkspace.svelte] --> Provider[Chat store provider]
  Provider --> Store[canvas-chat.svelte.ts]
  Store --> Window[CanvasChat window]
  Window --> Room[Member chat panel]
  Window --> Assistant[Assistant panel]

  Store --> ChatApi[src/lib/chat/api.ts]
  ChatApi --> ChatRoute["/api/canvases/:id/chat"]
  ChatRoute --> ChatRows[canvas_chat_messages]
  Store --> ChatRealtime[canvas:id:chat realtime]
  ChatRealtime --> ChatRows

  Assistant --> AiRoute["/api/ai/canvas-assistant"]
  AiRoute --> AiRuntime[AI runtime]
  AiRoute --> AssistantThreads[canvas_assistant_threads]
  AiRoute --> AssistantRows[canvas_assistant_messages]
```

`CanvasWorkspace.svelte` provides the chat store above sibling subtrees that
need it. The floating launcher/window consumes the store directly, and the
conference fullscreen view renders it in the **Canvas** tab beside the
ephemeral **Call** tab.

## Responsibility Split

| Section | Responsibility |
| --- | --- |
| Workspace shell | Provides the store and hides chat from public viewers. |
| Chat store | Owns open/minimized/maximized state, active tab, member-chat cache, optimistic entries, unread count, mention member list, and realtime subscription. |
| Assistant store | Owns private assistant histories, active assistant thread, per-thread message cache, local draft histories, and streaming locks. |
| Chat components | Render the launcher, window, member chat panel, assistant panel, message lists, composers, and @mention picker. |
| Chat schemas | Validate member message rows, API responses, assistant rows, assistant requests, and member list responses. |
| Chat API wrappers | Call chat endpoints and parse responses into typed client data. |
| Member chat route | Lists latest member messages and inserts new messages with author metadata. |
| Members route | Returns all canvas members for @mention autocomplete. Requires reader role. |
| Assistant thread routes | List, rename, delete, and load the caller's private assistant histories for one canvas. |
| Assistant AI route | Streams model responses and persists completed assistant turns. |

## Key Modules

| Module | Responsibility |
| --- | --- |
| `src/lib/stores/chat/canvas-chat.svelte.ts` | Store and context provider for all canvas chat surfaces. |
| `src/lib/stores/chat/canvas-assistant.svelte.ts` | Assistant history state, per-thread cache, and thread actions. |
| `src/lib/components/canvas/chat/CanvasChat.svelte` | Top-level launcher and window composition. |
| `src/lib/components/canvas/chat/CanvasChatRoomPanel.svelte` | Shared member chat room with @mention highlight. |
| `src/lib/components/canvas/chat/CanvasChatComposer.svelte` | Message composer with @mention autocomplete picker. |
| `src/lib/components/canvas/chat/CanvasAssistantThread.svelte` | Active private assistant thread. |
| `src/lib/components/canvas/chat/CanvasAssistantHistorySidebar.svelte` | Assistant history list with new, select, rename, and delete actions. |
| `src/lib/chat/mentions.ts` | `mentionPattern` and `segmentMentions` helpers for @mention regex and highlight splitting. |
| `src/lib/chat/schema.ts` | Zod schemas and row-to-client mapping, including `ChatMember`. |
| `src/lib/chat/api.ts` | HTTP client helpers. |
| `src/routes/api/canvases/[canvasId]/chat/+server.ts` | Member chat GET/POST endpoint. |
| `src/routes/api/canvases/[canvasId]/chat/members/+server.ts` | Canvas member list for @mention. Requires reader role. |
| `src/routes/api/canvases/[canvasId]/assistant-threads/*` | Private assistant history endpoints. |
| `src/routes/api/canvases/[canvasId]/assistant-messages/+server.ts` | Compatibility endpoint for the latest private assistant history. |
| `src/routes/api/ai/canvas-assistant/+server.ts` | Assistant streaming endpoint. |
| `src/lib/server/canvas-assistant-chat.ts` | Idempotent assistant turn persistence. |

## Data Model

Member chat rows:

```text
canvas_chat_messages
  id uuid primary key
  canvas_id uuid
  content text, 1..4000 characters
  metadata jsonb, usually { author: { id, name } }
  created_by uuid
  created_at timestamptz
```

Client shape:

```ts
type ChatMessage = {
  id: string
  canvasId: string
  content: string
  author: { id: string; name: string } | null
  createdBy: string | null
  createdAt: string
}
```

Assistant rows:

```text
canvas_assistant_threads
  id uuid primary key
  canvas_id uuid
  user_id uuid
  title text, 1..80 characters
  created_at timestamptz
  updated_at timestamptz

canvas_assistant_messages
  id text primary key
  thread_id uuid
  canvas_id uuid
  user_id uuid
  role user | assistant | system
  parts jsonb
  metadata jsonb
  created_at timestamptz
```

Assistant thread ids are client-generated UUIDs for local drafts, then persisted
on the first completed turn. Assistant message ids are AI SDK `UIMessage.id`
values. Completed turns are upserted by id so retries and finish handling remain
idempotent.

## Member Chat Load Flow

History loads lazily when the chat window first opens, or when another surface
explicitly calls `ensureLoaded()`.

```mermaid
sequenceDiagram
  participant User
  participant Store as Chat store
  participant Api as Chat API
  participant Route as /chat route
  participant Db as canvas_chat_messages

  User->>Store: Open chat
  Store->>Store: Seed from canvas cache
  Store->>Api: listChatMessages(canvasId)
  Api->>Route: GET /api/canvases/:id/chat
  Route->>Db: Load latest 200 rows
  Route->>Route: Resolve author profile names
  Route-->>Store: Sent messages
  Store->>Store: Merge with pending/failed extras
```

Older history and pagination are out of scope today; the route returns the
latest 200 messages.

## Member Chat Send Flow

Sending is optimistic. The store creates a pending message with a
client-generated UUID, then posts that same id to the server.

```mermaid
sequenceDiagram
  participant User
  participant Store as Chat store
  participant Route as /chat route
  participant Db as canvas_chat_messages
  participant Rt as Realtime

  User->>Store: Send text
  Store->>Store: Append pending entry
  Store->>Route: POST id + content
  Route->>Db: Insert message row
  Db-->>Rt: INSERT event
  Rt-->>Store: Echo or remote message
  Route-->>Store: Saved row
  Store->>Store: Mark sent or failed
```

Important details:

- Empty messages are ignored by the store and rejected by schemas.
- Messages over 4000 characters are rejected by schemas and the database check.
- Failed sends remain local because no row was broadcast.
- Unique-id retries return the existing row if it belongs to the caller.
- Realtime echoes are deduped by id and can confirm pending sends before the
  POST response returns.

## Realtime And Unread Flow

See [Realtime pass conditions](REALTIME_VERIFICATION.md#realtime-pass-conditions)
for the two-account member chat and reconnect checks.

The store subscribes from mount, not from first open, so unread badges work
before a user opens the window.

```mermaid
flowchart TD
  Insert[canvas_chat_messages INSERT] --> Parse[Parse row schema]
  Parse --> Existing{Already local?}
  Existing -->|Yes| Confirm[Mark local entry sent]
  Existing -->|No| Append[Append sent entry]
  Append --> Visible{Chat panel visible?}
  Visible -->|Yes| Done[No unread change]
  Visible -->|No| Own{Created by current user?}
  Own -->|No| Badge[Increment unread]
  Own -->|Yes| Done
```

Unread means a member chat message arrived while the chat room was not visible.
If the window is open on the Assistant tab, the badge is shown on the Chat tab.

## Canvas Assistant Flow

The Assistant tab is private to the current user.

```mermaid
sequenceDiagram
  participant Panel as Assistant panel
  participant Route as /api/ai/canvas-assistant
  participant Ai as AI runtime
  participant Threads as canvas_assistant_threads
  participant Db as canvas_assistant_messages

  Panel->>Route: POST canvasId, threadId, modelId, webSearch, messages
  Route->>Route: Validate model and membership
  Route->>Route: Load saved scene document titles
  Route->>Ai: streamCanvasAssistant
  Ai-->>Panel: UI message stream
  Route->>Threads: Upsert active thread on finish
  Route->>Db: Persist user + assistant messages on finish
```

Saved scene documents from the canvas are offered as assistant context: titles
are included up front, and document content loads on demand. Assistant rows are
not realtime-published; active output arrives through the stream and saved
histories reload through HTTP. Thread switching, rename, delete, and new-chat
actions are disabled while the active assistant response is streaming.

## @Mention Feature

Typing `@` in the composer opens an autocomplete picker populated from a
dedicated member list endpoint. Received messages containing `@YourName` are
highlighted for the current user.

### Member List Load Flow

Members load once per canvas session, independently of chat message history.
The store fetches them on `openWindow()` and when the active canvas changes.
The conference fullscreen panel calls `ensureMembersLoaded()` when its chat
panel opens.

```mermaid
sequenceDiagram
  participant Store as Chat store
  participant Api as Chat API
  participant Route as /chat/members route
  participant Db as canvas_members + profiles

  Store->>Api: listChatMembers(canvasId)
  Api->>Route: GET /api/canvases/:id/chat/members
  Route->>Db: Join canvas_members with profiles
  Route->>Route: Sanitize display names (strip HTML, normalize)
  Route-->>Store: [{ id, name }]
  Store->>Store: mentionMembers = items
```

Members are cached in a module-level `Map` keyed by canvas id. A load failure
is silently swallowed — the picker just stays empty.

### Composer Autocomplete

Pressing `@` (or typing any `@word` at word start) opens the picker. Closing
happens on `Escape`, selection, or when the `@` token is deleted.

- Matches filter by `name.includes(query)` and cap at 6 results.
- `ArrowUp`/`ArrowDown` navigate; `Enter`/`Tab` select; `Escape` dismisses.
- `pick()` splices `@Name ` in place and moves the caret.

### Highlight Logic

`src/lib/chat/mentions.ts` handles both the regex and the highlight split:

- `mentionPattern(name)` builds a case-insensitive regex that matches
  `@FullName`, `@FirstName`, or `@LastName`, longest alternative first, with a
  lookahead requiring a word boundary (`\s`, punctuation, or end-of-string).
  Input is sanitized through DOMPurify (client) and manual stripping (server)
  before the regex is built, preventing injection.
- `segmentMentions(content, name)` runs the pattern against a message and
  returns `{ text, hi }[]` segments. The panel renders `<mark>` around `hi`
  segments.

The highlight only fires for the currently logged-in user's name — other users'
names in the same message are not highlighted.

## Access And Permission Boundaries

Chat is members-only:

- Public viewers do not get the chat launcher.
- The store skips realtime traffic when `getEnabled()` is false.
- Member chat GET/POST require canvas membership.
- Assistant history and generation require canvas membership.
- Shared chat RLS scopes readable rows and realtime delivery to allowed users.
- Assistant message RLS is private to `user_id = auth.uid()`.

Client gating is for user experience. Server routes remain the authority.

## Failure Boundaries

Member chat load errors, send errors, and assistant load errors are tracked
separately so one tab can fail without breaking the other. Canvas switches reset
per-canvas state and then seed from module-level caches keyed by canvas id.

## Where To Add New Behavior

Use the smallest owner of the behavior:

- Add member chat UI behavior in the chat components.
- Add optimistic send, unread, tab, or cache behavior in the chat store.
- Add member chat payload fields in `src/lib/chat/schema.ts`, the `/chat`
  route, and the `canvas_chat_messages` table together.
- Add assistant request fields in `canvasAssistantRequestSchema` and
  `/api/ai/canvas-assistant`.
- Add assistant persistence behavior in `persistCanvasAssistantChat`.
- Add model/tool behavior in the AI runtime.
- Change membership or public-viewer behavior in both the client gate and the
  server routes/RLS policy.
- Change @mention highlight logic (regex, word-boundary rules) in
  `src/lib/chat/mentions.ts`.
- Change @mention picker behavior (key handling, result count) in
  `CanvasChatComposer.svelte`.
- Change which member fields are exposed for @mention in the `/chat/members`
  route and `ChatMember` schema.
