# Verify canvas collaboration

Use `vp run verify` for the standard checks. Add the checks below for the
behavior you changed. Run commands from the repository root.

| Change | Command | What to check |
| --- | --- | --- |
| Any code change | `vp run verify` | SvelteKit type generation, `vp check`, Svelte diagnostics, component architecture, unit tests and the production build all pass. |
| Component behavior or accessibility | `vp run test:stories` | Storybook interactions and accessibility checks pass in Chromium. |
| Layout, pointer behavior or hydration | `vp run test:visual` | Playwright checks the built Storybook and app preview. Inspect any diffs against the macOS baselines before updating snapshots. |
| Authentication, sharing, drawing, member chat or Realtime | `vp run verify:realtime` | Two signed-in users see each other's changes live and retain them after reload. |
| Editor startup, rendering or loading performance | `vp run verify:performance` | Three authenticated Chromium loads yield paint and canvas-ready timings. Zoom responds each time. |

The [component test contract](COMPONENT_ARCHITECTURE.md#story-and-test-contract)
explains browser coverage. For example, the [chat composer story](../src/lib/components/canvas/chat/stories/CanvasChatComposer.stories.ts)
checks mention completion and submission. Use the realtime check to verify
that a second signed-in user actually receives a message.

## Local setup

Use Node 24 or newer (CI uses 24), the Vite+ CLI and the Bun version pinned in
[package.json](../package.json). For the two signed-in checks, start Docker
and install the Supabase CLI (CI uses 3.6.0).

```sh
vp install --frozen-lockfile
vp exec playwright install chromium firefox
vp run verify
vp run verify:realtime
vp run verify:performance
```

Install WebKit with `vp exec playwright install webkit` for the visual suite.
On Linux, add `--with-deps` to the browser installation command if system
libraries are missing. Repeat browser installation after Playwright upgrades.

Run the signed-in checks **one at a time**. The [local fixture](../tests/ci/canvas-shared/fixture.mjs)
builds the app, starts a preview on port `55175` and creates a temporary
Supabase project on ports `55320`–`55322`. Each run seeds synthetic data
and uses its own credentials.
You can skip the README's hosted project and `.env` setup. The fixture covers
only the schema and permissions these flows need. It makes no AI or media calls.

## Realtime pass conditions

1. **Sign in and join.** The owner in Chromium and a distinct editor in Firefox
   open the same private canvas. Confirm both participants are present and
   that moving the pointer in either window moves the peer's cursor. Two
   windows signed in as one user share a presence identity.
2. **Draw and edit.** The owner draws a pencil stroke. The editor creates and
   commits text. The owner edits that same element. Each peer must see the
   committed change live, with one stroke and one updated text element.
3. **Send member chat.** Each user sends a unique message on the **Chat** tab.
   Each message appears once in both windows. A sender can see an optimistic
   copy before a write succeeds.
4. **Reconnect.** The runner interrupts only the editor's Realtime connection.
   The owner adds a text element and a chat message during the gap. After
   rejoining, the editor must see a **new** text element and message from the
   owner before any reload.
5. **Check live state.** Before reloading either window, check that earlier
   drawings and messages are still visible alongside the new ones. Only the
   two changes made while Firefox was disconnected can be missing in Firefox.
6. **Verify persistence.** Reload both windows and reopen chat. Check that all
   committed changes, including both gap items, appear once. Compare the saved
   IDs and final values with `canvas_elements` and `canvas_chat_messages` in
   the disposable database.

For each live write, compare the HTTP result with Supabase Realtime by table,
operation, saved ID and actor. Expect one matching change per connected browser.
Count the text insert and its update separately. A duplicate event can be
invisible in the UI because the stores merge changes by ID.

**Gap recovery is diagnostic.** Record separately whether the editor saw the
missed text and missed message before reload. Either can be absent without
failing the run. Failure to receive new work after reconnect or to restore
saved work after reload fails the run.

## Read the results

On pull requests, [Component safeguards](../.github/workflows/components.yml)
runs **Canvas realtime verification** and **Canvas performance** in separate
jobs. Open the workflow run from the PR summary to download `canvas-realtime`
or `canvas-performance`. GitHub keeps both artifacts for seven days. Locally,
both commands print summaries. Set `RUNNER_TEMP` to an existing writable
directory to keep the same JSON files.

- **`canvas-realtime.json`** lists passed steps and the first failure stage.
  In `visible_before_reload`, `true` means the missed change appeared after
  rejoining, `false` means it was still missing, and `null` means the check
  did not reach that observation.
- **`canvas-performance.json`** reports the three samples and rounded median
  of each metric in milliseconds. FCP measures the first contentful paint.
  LCP uses the latest largest contentful paint candidate before zoom input.
  Canvas ready requires visible seeded text and a usable **Zoom in** button.
  Compare medians on equivalent runners. The job checks valid measurements
  and interaction without imposing a speed threshold.

### Troubleshooting and cleanup

- **Setup or preview** — Check Docker, the CLI version, available ports and
  disk space for the first image pull. Run `vp build` separately for compiler
  diagnostics. Use `vp env doctor` for toolchain issues.
- **Sign-in or join** — Check browser installation, the editor membership
  and the fixture's row-level read policies and Realtime publication.
- **Missing live changes** — Check the HTTP response first, then the matching
  Realtime event and peer UI. An element write also records canvas history.
  If only the final reload succeeds, live delivery remains unverified.
- **Interruption** — The runners normally close browsers, stop the preview
  and remove their temporary Supabase project even after assertion failures.
  If interrupted, match the `canvas-ci-` project ID in Docker to the ID in
  the temporary `supabase/config.toml`. Run
  `supabase stop --no-backup` only from that temporary project root. Leave
  other projects running.

## Manual production smoke test

Use two authorized test accounts with owner and editor access to an existing
private test canvas containing only synthetic content. These checks leave
saved changes and chat history. If that setup is unavailable, mark production
**unverified**. Keep forced disconnects, fixture scripts and database queries
local.

1. Record the deployment revision and UTC start time. Use separate browser
   profiles, for example Chrome and Safari. Open Network in each before loading
   the canvas. Confirm the accounts, both participants and live cursor movement.
2. Draw a small stroke as owner. As editor, create unique test text and click
   away to commit it. As owner, edit that text and commit. Check each
   `POST /api/canvases/:id/elements` returns 201 and the peer sees the change
   once without refreshing. The edit should retain the original element ID.
3. In each window choose **Open canvas chat → Chat**. Send one unique test
   message per account. Match each successful `POST /api/canvases/:id/chat`
   response to the peer's Supabase Realtime insert and one visible message.
   Compare IDs in the inspector only.
4. Reload both pages, reopen chat and confirm the stroke, final text and both
   messages each appear exactly once. Close only the test tabs. Record the
   end time and correlate the same UTC interval with Vercel request statuses
   and Supabase Realtime errors when available. Mark missing evidence unverified.

## Results record

### Local run on 2026-12-28

The working tree based on `71aa19d` passed the two-account check on macOS
with Chromium and Firefox. Runs between 11:15 and 11:21 UTC included Node
24.24.0 with Supabase CLI 3.6.0 and Node 26.15.1 with Supabase CLI 2.75.0.
After Firefox rejoined, both browsers showed the new drawing and message.
**Firefox needed a reload to recover both changes made during its disconnect.**
The saved elements and messages matched the database. A separate run with
an intentionally duplicated event failed at `disconnect` and cleaned up
the disposable project.

With Node 24 and Supabase CLI 3.6.0 the three authenticated loads had
medians of 60 ms FCP, 60 ms LCP and 191 ms canvas ready. Compare future
measurements on equivalent hardware.

This local run did not cover production or hosted CI.

### Recording another run

Record the UTC date and interval, tested revision, local/PR/deployed environment,
browser pair, pass or failure by step, both pre-reload gap observations where
applicable, and any skipped or unverified checks. Include a failure stage or
sanitized counts when useful. Keep credentials, private IDs, content, raw
frames, cookies, and log exports out of reports.
