# kAI Desktop frontend specification

kAI Desktop brings chat, knowledge, agents, calendar, and workspace administration into a resizable desktop app. The approved starting point is Linux with a bundled Tauri 2 window, a Vite and React renderer, Authelia sign-in, and a complete live chat workflow. The milestones below lead from that first workflow to the full product. Since 2026-12-21 the renderer is built on the Astryx design system; the Quiet Fluidity boards remain the content reference.

## Implementation handoff

- [x] Review the original Vite and Tauri app, its data layer, and its frontend test strategy.
- [x] Confirm Linux as the first desktop target, Quiet Fluidity as the design source, and live sign-in and chat as the first milestone.
- [x] Record the target architecture, feature acceptance criteria, and release checks.
- [x] Add the desktop app, native sign-in, and the first chat workflow under `apps/desktop`.
- [x] Verify packaged Linux sign-in and live chat in [Milestone 1](#milestone-1-shell-sign-in-and-chat).
- [x] Deliver the chat and file workflows in [Milestone 2](#milestone-2-chat-and-file-parity). The artboard review and model override decision remain open.
- [x] Deliver the workspace workflows in [Milestone 3](#milestone-3-agents-skills-connectors-and-documents). A live third-party OAuth provider and the full artboard review remain open.
- [x] Add the [local test stack](../README.md#run-the-full-stack) and repeatable credentials setup for manual review before Milestone 4.
- [x] Rebuild the renderer to the Quiet Fluidity boards. See [UI rebuild to the Quiet Fluidity boards](#ui-rebuild-to-the-quiet-fluidity-boards) for the verification and open items.
- [x] Rebuild the renderer on the Astryx design system, keeping behaviour, API calls and permission rules. See [Astryx rebuild](#astryx-rebuild).
- [ ] Start [Milestone 4](#milestone-4-calendar-settings-and-cross-app-navigation) with personal calendar setup, the week and month views, and event editing. The calendar screens are built and pass fixture tests. Verification against a running Calendar service is pending.
- [ ] Complete Milestones 5 and 6. The Admin screens for Milestone 5 are built and pass fixture tests. Verification with role-specific accounts against a running Identity service is pending.

Start with [the desktop app runbook](../apps/desktop/README.md), this checklist, and the first unchecked criterion in the active milestone. Update the checklist with verification evidence when completing a criterion. Record a failing check and its reproducer here if the next session will need them. Keep the reference checkout `/workspace/Coding/llm-microservice` read-only. Its `frontends/desktop` implementation and `docs/frontend/{ui-spec,design-system,testing,keyboard,i18n,linux-app}.md` document the original behavior.

The local `.idea/README.md` indexes the Quiet Fluidity artboards. Serve the directory over localhost to view its interactive boards. The export is locally ignored. A fresh clone needs a copy of that design handoff for review. Since the Astryx rebuild the boards are a reference for content and states only; the look comes from Astryx and the kAI theme.

### Manual checkpoint before Milestone 4

- [ ] Sign in as `kaimember`, create a project and chat, send a message, and reload its history after the answer finishes streaming.
- [ ] Upload a small Markdown file, wait for indexing, open its preview in Documents, and attach or mention it in chat.
- [ ] Exercise the Agents, Skills, and Connectors screens. Switch to `kaiadmin` to compare the controls available to each role.
- [ ] Review the current screens against the content of the Quiet Fluidity artboards. Calendar and settings can be checked via their backend APIs while Milestone 4 is pending. Provider OAuth needs a configured third-party connector.

### Astryx rebuild

On 2026-12-21 the renderer moved to [Astryx](https://github.com/meta/astryx) (`@astryxdesign/core` 0.7.31, MIT) with its neutral theme, to follow Astryx's conventions instead of the glass look. Every screen was rebuilt area by area; behaviour, API calls, query keys, permission rules and the English and Vietnamese catalogs were kept. Notes and screenshots per area are in `.idea/progress/astryx-*.md` and `.idea/shots/astryx-*.png`.

- **Layout:** `src/theme` holds the kAI theme and the providers. `kaiTheme.ts` extends Astryx's neutral theme with a cobalt accent for primary buttons, focus rings, accent text and the selected sidebar item; `npx astryx theme build src/theme/kaiTheme.ts` regenerates `kai.css` and `kai.js`. `Providers.tsx` wires `<Theme>`, Astryx's Vietnamese strings, router-aware links and the toast layer. `src/shell` holds the frame (`AppShell`, `Sidebar`), the command palette, shortcuts, history dialogs and the page contract in `Page.tsx`. The feature areas are `src/chat`, `src/documents`, `src/workspace` (agents, skills and connectors), `src/calendar`, `src/settings` and `src/admin`. `src/app/messages.ts` merges each area's catalog.
- **Styling rules:** components and their props first, then Astryx tokens. Screens import no CSS and use no hex or px values. `src/theme/app.css` holds the only page-level rules, in the lowest cascade layer (`src/theme/layers.css`): the full-height root and the in-app "Always reduce motion" switch, because Astryx follows only the operating system's setting. Chat text size applies a nested `<Theme>` around chat message text (`src/theme/ReadingSize.tsx`).
- **Type and spacing grid:** set in `src/theme/kaiTheme.ts`, so Astryx's own components follow it too.
  - Font sizes are multiples of 4: 12, 16, 20, 24, 28, 32, 36 and 40 px, with body text at 16/24. Labels in controls are 16/20. Each text role's line height is also a multiple of 4.
  - Control heights (buttons, inputs, selects) are 32, 40 and 48 px for small, medium and large.
  - Spacing follows an 8-point grid with 4-point half steps. Below 16 px use 4, 8 or 12; from 16 px up use multiples of 8. Astryx's 2, 6, 20, 28, 36 and 44 px steps are remapped to fit.
  - In screens, spacing props take the steps 1, 2, 3, 4, 6, 8, 10 and 12. Fixed sizes above 16 px are multiples of 8.
  - Assistant replies sit directly in the message column with no bubble, so they line up with the sender name.
  - Screens keep one 24 px side edge. `PageHeader` pads 12 px above and below and 24 px at the sides, which matches a page body's `padding={6}`; tab rows, side lists and footers on a screen start on the same line.
  - A list pane's header (`PaneHeader`) and the page header beside it are one band: both rows are at least 40 px, so both headers are 64 px with their dividers on one line, and both titles start 24 px in. A detail page beside a list pane has no breadcrumb, because the pane already names the list; Admin keeps its group trail, which says more than the pane does.
  - Page header actions keep their whole labels; a long title shortens first.
  - Key caps inside a primary button are white with dark labels in light mode, and solid dark with light labels in dark mode, like the sidebar's.
  - Artifacts (files an agent writes): a new file in a live reply opens the panel by itself (the newest one) when the panel can sit beside the chat, without moving the cursor; a file the person closed, and a finished reply's files, stay closed. Docked in a wide window the panel starts at half the page area; its edge drags, the arrow keys, Home and End move it, Enter or a double-click returns it to half, and the conversation keeps at least 560 px.
  - HTML artifacts render in an `iframe` with an empty `sandbox` (no scripts, forms, pop-ups or navigation) and their own Content-Security-Policy, written as the file's first element, that blocks every request to another site (`src/chat/pagePolicy.ts`). A Source switch shows the code. JSON arrays of objects show as a table; other JSON as formatted code.
  - Side panels open in place. A panel that replaces another (the document assistant replacing the Details rail) swaps in the same frame and fades its content in with Astryx's `useEntryAnimation('fadeIn')`; nothing slides across the page.
- **Documented exceptions** (inline styles where Astryx has no prop): time-based event placement in the calendar grid, `pre-wrap` for extracted page and chunk text, image and canvas previews, the HTML preview frame, and hidden file inputs behind upload buttons. `npx astryx doctor --built src` lists them as warnings; there are no failures.
- **Checks:** `npx tsc --noEmit -p .`, `npx vitest run src`, `npx playwright test`, `npx vite build` and `npx astryx doctor --built src`. Results are recorded in the progress files.
- **Not yet verified:** a packaged WebKitGTK run. Astryx relies on recent CSS (`light-dark()`, `@scope`, anchor positioning), so run `make desktop-build` and check the screens in the native window before release.
- **Open decision, packaged app:** an HTML artifact inherits the app's CSP, whose `style-src 'self'` blocks the page's inline styles, so in the packaged app such pages show unstyled (scripts and outside requests are blocked either way). Allowing them needs a CSP change for security review, for example `style-src 'self' 'unsafe-inline'` or serving previews from a separate origin. The dev server applies no CSP, so it shows them styled.
- **Open decisions from the rebuild:**
  - "Reduce transparency" has no effect while the app has no translucent surfaces; Appearance says so. Hide it or keep it.
  - The Vietnamese word for "agent" differs between catalogs ("Trợ lý" and "Tác tử").
  - The Calendar shortcuts (C, T, D/W/M/A, Page Up/Down) and Ctrl/⌘+S in the agent editor work but are not listed in the shortcuts dialog.
  - Calendar has no navy colour in Astryx's palette, so "Navy" is shown as "Purple"; the stored ID is unchanged.

### UI rebuild to the Quiet Fluidity boards

This section records the earlier rebuild, now superseded by the [Astryx rebuild](#astryx-rebuild) for layout and styling.

The renderer was rebuilt on 2026-12-16 to match the boards in `.idea/latest/*.dc.html`. The earlier screens did not follow them. Behaviour, API calls, query keys and permission rules were kept.

- **Verification in Chromium with fixtures:**
  - `npx tsc --noEmit -p .` passes.
  - `npx vitest run src` passes 79 tests.
  - `npx playwright test` passes 31 tests, and 93 of 93 with `--repeat-each=3`.
  - `npx vite build` succeeds.
  - Screenshots at 1440 px in light and dark were compared with the board renders.
- **Not yet verified:** a packaged WebKitGTK run, and the screens against the live services.
- **Rebuild before checking the desktop app.** `make desktop` reuses an existing debug binary, so run `make desktop-build` first, or use `make desktop-dev`.
- **Needs review:** `src-tauri/capabilities/default.json` adds `http://127.0.0.1:8005/calendar` and `/calendar/**` for the calendar client, and `http://127.0.0.1:8003/me`, `/users/me/settings`, `/users/me/preferences` and `/users/me/consent` for Settings and consent. Admin adds ten Identity paths on `http://127.0.0.1:8003`: `/org`, `/org/groups`, `/org/groups/*`, `/org/groups/*/members`, `/org/groups/*/members/*`, `/org/members`, `/org/members/*`, `/org/members/*/reactivate`, `/org/invitations` and `/org/invitations/*`. A `*` also matches across `/`. Identity enforces roles on every write; the allowlist does not.
- **Settings and consent (2026-12-19):** `src/settings` has Profile, Time and location, Privacy, Appearance and Keyboard, rebuilt to the five `Settings*` boards. Notes are in `.idea/progress/settings.md` and `.idea/progress/settings-boards.md`. Chat text size and reduced motion are device-local preferences. Language, clock and week start save to Identity and drive the app locale and the calendar. Appearance stays device-local. A first-use consent dialog follows the DialogsChat board; dismissing it records nothing and does not block chat.
- **Admin (2026-12-19):** `src/admin` builds all eight `Admin*` boards and the admin dialogs. Notes are in `.idea/progress/admin.md`. Organization admins see the organization, every group, invitations, removed members and organization settings. Group admins see only the groups they administer. A refused write syncs access and hides Admin if the role is gone.
- **Documents list assistant:** the library has its own assistant thread, toggled with Ctrl/⌘+J. It sends a `page_context` hint about the visible list, including up to 10 document titles and statuses.
- **Design decisions:**
  - Admin appears in the sidebar footer for organization and group administrators only. Members are redirected from `/admin` to Chat.
  - Open: the SettingsLocation board says the account time zone drives every calendar view. The calendar keeps its own zone, and the copy says so. Decide whether the calendar should follow the account zone.
  - Open: the consent dialog board is required (no close, no Esc). The app lets people dismiss it without recording anything.
  - Open: the Keyboard board lists shortcuts the app lacks (theme switch, previous message, `/` skills, attach, row menu, rename, delete). They are omitted.
  - Account creation: Identity refuses it, so the invite dialog shows the board's account switch disabled with the operator handoff. Confirm this copy.
  - Projects stay in the sidebar, although the boards do not show them (confirmed 2026-12-18).
  - Open: the consent dialog and Privacy say nothing is shared with third parties, as the DialogsChat board does. Shared time zone and location reach the configured model provider with the request, so legal or product review should confirm the wording.
- **Backend gaps, shown as omitted or disabled and never faked:**
  - Chat:
    - No message timestamps, run durations or per-message agent.
    - No share endpoint and no connector-authorization state.
    - No upload byte progress.
  - Admin:
    - No member source ("From sign-in"), last active time, agent usage, draft or retired agent status, skill usage, connector usage or health history.
    - A member's groups come from one request per group.
    - Group documents are hidden from organization admins who are not members. A banner explains this.
    - No group-scoped editors: New agent, New skill and Add server open the normal editors.
  - Settings:
    - The consent log cannot be read, so Privacy shows only the current record.
    - The native session caches the profile until the token refreshes; the renderer overlays fresh values.
  - Agents, skills and connectors:
    - Agent model fields cannot be cleared once set.
    - No "used by" endpoints, no skill add-file or duplicate endpoints, and no owner display names.
  - Documents:
    - No page images or citation page numbers.
    - The Documents list assistant cannot be scoped to the visible documents: neither `/chat/query` nor the agent's document search accepts a scope or document IDs. The list sends a `page_context` hint only.
    - No chunk totals.
  - Calendar:
    - No provider OAuth or sync; only the account created by setup works.
    - An event cannot move to another calendar.
    - A description or location cannot be cleared.
    - No agent-change metadata.

## Architecture

| Layer | Target |
| --- | --- |
| Desktop | Tauri 2 bundles the renderer and runs OS integrations in Rust. The Linux build uses WebKitGTK. Vite serves the renderer during development. |
| Renderer | React and TypeScript with hash routes, a shared workspace shell, and lazy feature screens. The shell hosts navigation, access gates, settings, dialogs, and the right-hand assistant or artifact panel. |
| Components | Astryx (`@astryxdesign/core`) for controls, layout, dialogs, selection, focus and chat. The kAI theme extends Astryx's neutral theme with a cobalt accent. No feature CSS; lucide-react for icons. The theme's Figtree font is bundled. |
| State | TanStack Query owns fetched server data and mutations. Keep active runs, the open panel, and other client state separate from the server cache. Use Zustand when state must survive feature navigation. |
| Localization | FormatJS ICU messages for English and Vietnamese. Use locale-aware formatting for dates, time, counts, and bytes. Account settings own language, clock, and week start. Device preferences own appearance. |
| Identity | Native OIDC authorization code with S256 PKCE through the system browser. Use the exact loopback URI in `OIDC_REDIRECT_URI` and a separate Vite dev port. Sync the resulting access token with Identity. Keep refresh credentials in native session storage and scope requests to configured public services. |
| Platform API | Typed clients by service for Identity, Conversation, Chat, Agent Management, Knowledge, and Calendar. Use their current public HTTP contracts. The renderer uses service-scoped URLs for signed file operations and receives streamed chat through SSE. The worker and MCP gateway stay behind the service API. |
| Tests | Use unit tests for stream and state contracts, Playwright for reproducible UI flows and visual review, and a bundled Linux smoke run with the actual WebKitGTK engine and platform stack. |

Build each feature under its own boundary and share domain components where another screen uses them, such as document upload or connector setup. Keep the component library independent of service clients. Reuse old parsing, reconciliation, and keyboard behavior where the current contracts match. Map service errors to recovery states at the API boundary.

Use [Identity](identity.md), [Chat](chat.md), [Conversation](conversation.md), [Agent Management](agent.md), [Knowledge](../services/svc-knowledge/README.md), and [Calendar](calendar.md) as the current service references. Maintain the backend's authorization and consent rules in every screen, including when the workspace role changes while the app is open.

## Design and interaction baseline

- [ ] Use Astryx tokens for focus, type, spacing, elevation and motion, with the kAI theme in light and dark, and support system theme.
- [ ] Build the rail, feature list, reading pane, and right-hand panel from `Sidebar.dc.html` and the screen boards. Keep the composer available during scrolling. Collapse secondary regions at narrow widths and verify the calendar agenda at 720 px.
- [ ] Verify focus visibility, text contrast and an identifiable composer boundary in both themes, including in WebKitGTK. (The glass surfaces were dropped in the Astryx rebuild.)
- [ ] Cover loading, empty, error, pending, offline, and permission states for each feature. Preserve drafts on recoverable errors and make retry, reconnect, or return paths clear.
- [ ] Centralize shortcuts and surface them in the command palette and Settings. Verify focus return, modal priority, screen-reader labels, and Vietnamese IME composition. Honor reduced motion and keyboard navigation throughout.
- [ ] Render assistant Markdown, document content, and previews as untrusted input. Verify link handling and safe downloads. Keep remote content outside privileged desktop capabilities.

## Milestone 1 Shell sign-in and chat

**Done when** a user can complete browser sign-in from a bundled Linux build, start a chat against the platform, recover a disconnected stream, and reopen saved history. Browser fixture checks and a real desktop smoke run each exercise their part of the flow.

- [x] Scaffold a reproducible Vite, React, and Tauri app with npm and Cargo lockfiles and browser and native development commands.
- [x] Implement the first-run gates and chat shell guided by `Gates`, `ChatNew`, and `Main`. Cover sign-in, loading, retry, revoked access, and sign-out. The full artboard and accessibility review remains in the design baseline.
- [x] Open the system browser for Authelia. Validate callback state and use the configured loopback return. Sync after sign-in and token refresh. Load the signed-in profile and scopes and clear user-specific state on sign-out.
- [x] Load and open the user's conversations and rich message history. Start a new conversation from the first submitted message and keep the selection consistent when the server assigns its ID.
- [x] Submit `POST /chat/query`, consume the initial identifiers and run events incrementally, and keep Stop usable before the run ID arrives. Cancel through the run API and preserve any saved partial answer.
- [x] Resume using the latest SSE cursor and deduplicate replay. Keep a run scoped to its conversation when switching threads. On reopen, attach to any advertised active run. Reconcile with rich history after persistence and preserve the user's draft on a preflight failure.
- [x] Check the first message, continuation, history reload, and workspace access removal in Chromium. Verify queued Stop, cursor resume, and active-run replay with deterministic unit tests.
- [x] Build a Debian package and confirm the bundled Linux WebKitGTK window renders the sign-in screen with Vite offline.
- [x] Complete sign-in and a turn in the bundled Linux app against Authelia, Chat, Conversation, and the worker.

Verification on 2026-12-06 used a disposable Compose project with Authelia and the Echo worker. The bundled window completed browser sign-in, loaded workspace access, streamed an Echo reply, reopened the saved reply after a reload, refreshed its session, and signed out. Sign-in and chat also passed with the binary extracted from the Debian package. The live stack used locally available service images after a fresh worker build could not download its Daytona dependency. Go tests and vet ran against the current checkout. Stop and reconnect were exercised with deterministic streams.

## Milestone 2 Chat and file parity

Use the Chat boards, `CompChat`, `CompReply`, `DialogsChat`, and `Previews`. Include legacy behavior where the current APIs support it.

- [x] Select an accessible agent and show its configured model and reasoning effort from the Agent Management catalog. Support keyboard submission, document mentions, drag-and-drop, and draft recovery on preflight failure.
- [x] Add project creation, renaming, and deletion, plus conversation rename, move, and delete actions. Refresh the affected lists after each mutation.
- [x] Render Markdown, code, citations, tool activity, artifacts, and streaming state. Reconcile live blocks and sources with rich history.
- [x] Add copy, edit, continue, and regenerate. Edit and regenerate confirm truncation, preserve resolvable document mentions, and send a new turn.
- [x] Scope uploads to the conversation, including a new chat created at submission time. Reserve and confirm the signed upload, then wait for Knowledge indexing before the turn. Preserve files on failure and reuse an uploaded job after an interrupted response.
- [x] Render source documents and artifacts in the side panel. Support raster images, PDF, DOCX, XLSX, text, and a download action for unsupported formats. Refresh expired artifact preview URLs through rich history.
- [x] Verify concurrent chat runs, queued Stop, cursor replay, truncation, and attachment retry with deterministic tests. Exercise the project, attachment, and source flows in Chromium light and dark modes.
- [ ] Review the complete `ChatGenerating`, `ChatStates`, and `Previews` artboards, including tool and recovery states, in both themes. See the design baseline for contrast and keyboard checks.
- [ ] Resolve per-turn model and reasoning overrides before exposing them in the composer. Current Chat jobs carry the selected agent ID and the worker reads its model settings from that agent.

Milestone 2 verification used the Linux Debian debug build and a disposable Authelia, Chat, Conversation, Agent Management, Knowledge, and S3 stack. The worker used Echo and Knowledge used a local embedding fixture. The packaged app selected an agent, created a project chat, uploaded and indexed conversation-scoped files, streamed a reply, opened saved text, PDF, DOCX, and XLSX previews, and downloaded a file through a signed URL. Chromium fixtures covered document citations, image and unsupported-file previews, expired artifact URL renewal, and project and conversation mutations.

## Milestone 3 Agents skills connectors and documents

Use the workspace artboards, shared editors, and `DialogsWorkspace`.

- [x] List and edit agents with model settings, instructions, skills, connector links, and tool allowlists. Show editable and shared read-only states from the management catalog, allow personal duplication, and start chat with the selected agent.
- [x] Support skill authoring, signed file browsing and downloads, ZIP import, scope selection, and agent association. Check a failed import and recovery in Chromium and verify a valid archive in the packaged app.
- [x] Implement connector details and editing, server discovery and testing, per-user header credentials, and OAuth return or cancellation. Verify that the worker toolset returns the saved allowlist.
- [x] List and search scoped documents, track submitted upload IDs through indexing and reload, and open summary, pages, chunks, and the signed original. Restrict chunk edits and deletion to managers.
- [x] Open a document assistant with page context and citations. Verify shared read-only access, foreign personal document denial, and loading and unavailable states.
- [ ] Complete a sign-in against a configured third-party OAuth provider, including grant, denial, reconnect, and browser cancellation. The native loopback return and renderer outcomes have separate coverage.
- [ ] Review the full Agent, Skill, Connector, and Document artboards in both themes, including narrow layouts and keyboard focus.

Milestone 3 verification used the Linux Debian debug package with a disposable Authelia, Agent Management, Knowledge, and storage stack, a local MCP fixture, and the Echo worker. The smoke check created an organization agent, authored and imported skills, discovered a test tool, verified the allowlist returned to the worker, and exercised upload tracking, chunk editing, and page-context chat. A second Authelia account could read and duplicate the shared agent and received a denial for the first account's personal document. Chromium fixture tests covered ZIP failure and recovery, scoped document navigation, connector credentials, OAuth outcomes and cancellation, and document citations. The native callback accepted a matching backend denial and rejected a mismatched state.

## Milestone 4 Calendar settings and cross-app navigation

- [ ] Build Calendar month, week, and narrow agenda views. Verify timezone displays, all-day events, selection, and navigation against `CalendarWeek`, `CalendarMonth`, and `Narrow720`.
- [ ] Support personal calendar setup, event CRUD, attendees, calendar filtering, and recurrence with single-occurrence and following-series changes. Test DST boundaries and refresh the active range following agent calendar writes.
- [ ] Build Profile, Time and Location, Privacy, Appearance, and Keyboard settings. Sync persistent account preferences and implement device-local System, Light, and Dark appearance.
- [ ] Implement first-use or versioned consent and revocation. Verify timezone and location are shared with the worker only for the categories a user granted.
- [ ] Finish the command palette, registered navigation shortcuts, dialog focus, and consistent external-link behavior across screens.
- [ ] Complete English and Vietnamese messages and locale formatting for navigation, calendar, and settings. Check text expansion and input methods in the actual desktop app.

## Milestone 5 Workspace administration and parity decisions

- [ ] Match the org and group admin tabs in the artboards. Show the correct views for organization administrators, group administrators, and members.
- [ ] Implement member and group lists, invitations, role changes, membership changes, removal, and reactivation. Invitations grant workspace access after sign-in and the operator provisions Authelia credentials. Verify role changes and explicit group removals survive re-sync.
- [ ] Wire shared knowledge, agents, skills, connectors, and workspace settings wherever the current APIs support the action. Show read-only states for scoped access and confirm destructive actions using the design's dialogs.
- [ ] Resolve each known product or API gap below and add any additional gaps identified during implementation. Keep the UI and help text consistent with the available behavior.
- [ ] Verify every area of the admin UI with role-specific test accounts and with a stale session after access changes.

| Open decision | Current boundary and completion criterion |
| --- | --- |
| Chat sharing | The Chat artboard includes Share. Current Conversation CRUD is owner-scoped. Specify recipients, access and revocation, or explicitly retire the action from the design. |
| Account creation | The original member flows included account setup. Authelia file provisioning is separate from workspace invitations. Confirm the invitation copy and any operator handoff shown in Admin. |
| External calendar accounts | The current Calendar service documents a personal calendar and provider account records. Determine which provider connection or synchronization flows are product scope before exposing them. |
| Model and reasoning controls | The composer shows the selected agent's configured model and allowed reasoning effort. Chat's run payload carries the agent ID. Decide whether per-turn overrides belong in the composer and agree an authorized worker contract before enabling them. |
| Glass and motion | Glass was dropped in the Astryx rebuild, and motion follows Astryx's tokens. Reduced motion (system and in-app) has test coverage. Still open: contrast and the composer boundary in WebKitGTK, and whether the "Reduce transparency" setting stays. |
| Release platforms | Linux is the first supported desktop target. Agree a minimum distribution and desktop environment for release. Add macOS and Windows milestones if they enter scope. |

## Milestone 6 Desktop release

- [ ] Cross-check all nine artboard groups, including their light and dark variants, at the target desktop and narrow sizes. Record any approved differences in this spec.
- [ ] Run the frontend type check, tests, production build, and Tauri build in CI. Keep mocked UI flows deterministic and add a real-stack smoke job where credentials and browser interaction can be isolated.
- [ ] Build the service images from a clean checkout and verify a model-backed turn on the configured platform. Check streaming, saved history, and one scoped tool or source through the same desktop flow.
- [ ] Install and launch the Linux package on each supported environment without a frontend dev server. Test sign-in, chat, sign-out, offline recovery, file opening, and window resizing in WebKitGTK. Include Wayland coverage and record driver-specific findings.
- [ ] Check CSP, scoped Tauri capabilities and public API requests, token handling, and unsafe Markdown, URLs, and previews. Verify renderer builds contain only public runtime configuration.
- [ ] Verify keyboard-only use, screen-reader labels, light and dark contrast, reduced motion, long conversations, and large document lists. Measure cold start, bundle size, and stream rendering on the release target and record baselines.
- [ ] Publish a reproducible package and runbook covering install, backend configuration, upgrades, retained preferences, and troubleshooting. Verify a previous release can be upgraded and uninstalled cleanly.
