# Rust chat platform: proposed architecture

**Status:** design proposal, not implemented. This describes a target architecture for Cargo's chat feature and a staged path to reach it.

## Decision in brief

Move chat-domain behavior into Rust, but do not turn every module into a network service. Start with a Rust chat core that has hard module boundaries, then deploy the media processor separately because file and image work has a different resource profile. Extract other services when independent scaling or deployment is useful.

Keep the Electron renderer for the chat UI, current WebView access, and browser actions. Those actions need the user's authenticated tab and must remain on the device. Rust can own the action schemas, planning, validation, and result protocol; the local renderer executes a narrowly scoped action and reports what it verified.

Offer two execution modes behind the same Rust contracts:

1. **Local-first:** a Rust desktop agent calls Ollama and configured API providers directly, stores chats locally, and processes private attachments on device when possible.
2. **Hosted:** a Rust backend handles account sync, shared history, managed model routing, and elastic media workers. The client opts into sending each attachment or conversation context to that backend.

This fits Cargo's current desktop and BYOK/local-provider behavior. The current implementation stores chats as local JSON, encrypts provider keys with Electron `safeStorage`, routes answers in `src/main/ipc/chat.js`, extracts page context in `src/view/chat/attach.js`, and executes page actions in `src/view/browser-actions.js`.

## Scope and working assumptions

### User-facing requirements

- Multiple independent chats, each with its own provider, model, branch, and retry history.
- Stream answers; keep provider/model attribution visible; allow retrying the same request or retrying with a different model.
- Attach browser pages, long email threads, images, PDFs, text files, and saved Read & Learn material.
- Run optional web research with source URLs and keep answer generation independent from research-provider selection.
- Draft or perform supported page actions against the correct authenticated tab, then verify the visible result. Ask before destructive changes and stop at CAPTCHA/human checks.
- Keep long conversation context coherent without paying to resend every token on every turn.

### Assumptions until product numbers are available

- Desktop remains the primary client; there is no confirmed team collaboration or cross-device sync requirement yet.
- Users may select their own provider/API keys and may use local Ollama or FreeLLMAPI endpoints.
- Users expect a manually selected provider/model to stay selected. Automatic routing is an explicit **Auto** mode, not a silent override.
- A planning example of 10,000 daily active users making 20 turns/day would be 200,000 turns/day, about 2.3 turns/second on average. At an illustrative 5× peak factor, that is about 12 turns/second. This is a sizing example only; actual DAU, attachment share, concurrency, token sizes, and peak factor must replace it before capacity or cost commitments.
- Model inference and attachment processing dominate compute and variable cost. Routing/orchestration should be light and should not call another model unless a user-visible capability requires it.

### Initial non-goals

- Multi-region active-active deployment, a bespoke model-training platform, a vector database for ordinary chat, arbitrary website automation, sending email/message actions without review, and a separate service for every provider or UI feature.

## Target architecture

```mermaid
flowchart LR
  subgraph Device[User device · privacy and browser boundary]
    UI[Electron renderer · chat UI]
    WEB[Authenticated WebViews]
    AGENT[Rust desktop chat agent]
    LOCAL[(SQLite chat store · encrypted key references)]
    LOCALMODEL[Ollama / local FreeLLMAPI]
    ACTION[Scoped action executor]
    UI <-->|local typed IPC| AGENT
    UI -->|extract visible page context| WEB
    UI -->|validated action request| ACTION
    ACTION -->|operate + verify| WEB
    AGENT <--> LOCAL
    AGENT -->|direct local endpoint| LOCALMODEL
  end

  subgraph Cloud[Optional hosted mode]
    EDGE[API edge · auth · quota · SSE]
    ORCH[Chat orchestrator · Rust]
    DB[(Postgres · chats and turns)]
    BLOB[(Private object store · original attachments)]
    Q[Bounded media job queue]
    MEDIA[Media understanding workers · Rust]
    ROUTER[Model gateway · capability + budget routing]
    RESEARCH[Research service · search + source extraction]
    PROVIDERS[External model providers]
    EDGE --> ORCH
    ORCH <--> DB
    ORCH -->|only when needed| ROUTER
    ROUTER --> PROVIDERS
    ORCH -.->|opt-in current-information request| RESEARCH
    RESEARCH --> PROVIDERS
    ORCH -->|large/slow attachment| BLOB
    ORCH --> Q --> MEDIA
    MEDIA <--> BLOB
    MEDIA -->|derived text/layout + provenance| ORCH
  end

  AGENT -.->|explicit hosted/sync mode| EDGE
  AGENT -.->|user-approved provider route| ROUTER
```

The target is hybrid rather than “put everything in a remote cluster.” A backend cannot safely operate a browser tab that lives on the user's machine, and a hosted worker cannot reach an Ollama server bound to `localhost` on that machine. The desktop agent remains the local authority for local providers, credentials, page extraction, and action execution.

## Service boundaries

| Deployable | Owns | Does not own | Split/deploy reason |
|---|---|---|---|
| **Rust desktop agent / chat core** | Chat turn lifecycle, branch context, route policy, provider clients, cancellation, local persistence, capability checks | UI rendering or direct DOM actions | Always local; gives Electron a typed API and keeps local model access local |
| **Hosted chat API + orchestrator** | Authenticated turn API, run state, model-policy selection, research/media coordination, streaming events | User's browser session or local API-key storage | Hosted mode, account sync, team quota, or centrally managed providers |
| **Model gateway** | Provider adapters, model capability catalog, budget/rate checks, request normalization, streaming normalization, retry policy | Conversation ownership or page automation | Extract when provider integrations need independent release/scale or central usage controls |
| **Media worker** | OCR, document text/layout extraction, table/diagram hints, image understanding, derived artifact metadata | Conversation history or final chat response | Separate CPU/GPU profile and asynchronous job lifecycle justify a worker boundary |
| **Research worker/service** | Search query creation, retrieval, source snippets, URL metadata, freshness signals | Answer-model choice | Keep as an orchestrator module initially; extract if independent scaling or credentials require it |
| **Local action executor** | Typed, allow-listed actions against the originating tab, visible-result verification, human-check stop | Provider credentials or hosted browser sessions | Must remain paired with the local Electron WebView and user session |

### First production cut

Use three deployables, not a dozen:

1. Rust desktop agent (chat core, model adapters, local store, context policy).
2. Optional hosted chat API (orchestrator, gateway modules, Postgres access).
3. Media worker pool (queue consumer; only used when an attachment needs more than local/lightweight extraction).

Research can begin inside the orchestrator behind an interface. The model gateway can also begin as an internal Rust module. A process boundary is earned by independent scaling, failure isolation, team ownership, or deployment cadence—not by the number of boxes in a diagram.

## End-to-end request pipeline

1. **Compose.** The UI sends a `turn_id`/idempotency key, chat and branch IDs, user text, selected mode (`fixed` or `auto`), provider/model when fixed, research preference, attachment IDs, and originating page/tab reference.
2. **Resolve context.** Rust loads only the active branch's ancestors. It preserves recent turns exactly, uses a persisted compact summary for older history when the model context budget requires it, and retains source pointers so the user can inspect what was summarized. It never mixes sibling branches.
3. **Preflight and budget.** Check provider/model capabilities, maximum context, image/document support, attachment size, user budget, rate limit, and whether the request needs current web information. Do not call an LLM just to run deterministic checks.
4. **Classify attachments.** Hash and deduplicate inputs; validate MIME/size; keep the original separate from derived text. Reject unsafe files with a specific reason. Mark each extracted block with attachment ID, page number/region, extraction method, and confidence/coverage where available.
5. **Process media only as far as needed.** Text PDF: native text extraction first. Scanned PDF: OCR selected pages. Screenshot/photo with readable text: OCR/layout pass first. Charts, diagrams, handwriting, or visual questions: use a vision-capable model on the relevant image/crop. If the cheap pass is incomplete or ambiguous, offer or route to vision according to the user's Auto policy. Never replace the original with OCR output.
6. **Run optional research.** Research only if the user asks, the chat setting requires it, or the request clearly depends on changing facts and Auto research is enabled. Search uses its own provider route. Return a compact set of snippets, URLs, titles, and timestamps; do not stuff whole pages into context by default.
7. **Select answer route.** Fixed mode uses the chosen model exactly. Auto mode filters by required capabilities, allowed providers, privacy rules, latency target, and cost budget, then selects the least expensive model expected to meet that task class. A fallback to a different provider is explicit in the UI and recorded on the turn.
8. **Generate and stream.** Send a token-budgeted prompt to one answer model. Stream status and answer deltas with stable event IDs. Cancellation stops the provider request. Avoid routine “model A drafts, model B critiques, model C rewrites”; it multiplies latency and spend without a reliable quality guarantee.
9. **Validate.** Validate any structured action against a schema and allow-list. Check response shape, citations when required, and provider finish/error state. Use deterministic checks first. Call a second model only for a user-selected review step or a high-value task where the extra cost is justified.
10. **Execute page action locally.** If the response contains a supported browser action, send a typed plan to the renderer with the original `sourceTabId`. Show the proposed target and action; require confirmation for destructive operations; execute, inspect the visible result, and return verified success/failure. A CAPTCHA or identity challenge pauses for the user.
11. **Persist and explain.** Save the user request, assistant response, parent/branch, provider/model, sources, media provenance, action outcome, token usage, estimated/actual cost, and stage timings. Render the provider/model and any fallback clearly. The user can retry with the same route or switch model before retrying.

### Economy and quality policy

- **Three explicit modes:** `Fixed model`, `Auto · local first`, and `Auto · best value`. Auto routes only among providers the user allows; manual model choice never changes silently.
- **Capability before price:** remove models that lack the required context window, image/PDF input, tool-call format, or privacy/location policy before comparing cost.
- **One-pass by default:** call one model for the answer. A second model is a visible “review with stronger model” action or a task-specific gate, not a hidden default.
- **Smaller context:** branch ancestry + pinned facts + recent turns + compact summary. Keep sources and attachment provenance outside the natural-language summary so the answer can cite the original.
- **Cheap media path first:** native text extraction/local OCR before paid vision. Escalate only when image semantics, layout, or low extraction coverage requires it. Batch pages when possible and cache derived extraction by content hash.
- **Research only when useful:** cache normalized search results briefly by query + locale + date bucket; keep the cache short-lived for freshness. Deduplicate sources and cap snippets.
- **Prompt/token discipline:** trim duplicate system/developer content, cache stable prompt prefixes where the provider supports it, cap output tokens per task, and expose user-set daily/spend limits in Auto mode.
- **Retries are bounded:** one retry for transient provider failures with backoff/jitter and an idempotency key. Do not retry authentication, invalid model, unsupported capability, or user cancellation. Ask before switching providers when not in Auto mode.
- **No fabricated confidence:** use deterministic capability/coverage signals and observed route outcomes. Do not treat a model's self-reported confidence as a reliable quality score.

## API and event contract

The Electron client talks to the local agent through a local typed IPC boundary (or a loopback endpoint protected by a per-launch secret). Hosted traffic uses HTTPS. Use a streaming response for answer events; keep internal calls request/response unless the work is genuinely long-running.

Example turn request:

```json
{
  "turn_id": "01J...",
  "chat_id": "chat_...",
  "parent_message_id": "msg_...",
  "text": "Summarize the attached email thread and draft a reply",
  "route": {
    "mode": "fixed",
    "provider": "ollama",
    "model": "qwen3.5"
  },
  "research": "off",
  "attachments": ["att_..."],
  "source_tab_id": "tab_...",
  "allow_actions": true
}
```

Stream event types:

```text
turn.accepted       { turn_id, resolved_route, request_id }
stage.started       { stage, label }
stage.completed     { stage, duration_ms, summary? }
answer.delta        { sequence, text }
action.proposed     { action_id, source_tab_id, kind, summary, destructive }
turn.completed      { provider, model, usage, cost_estimate, sources, warnings }
turn.failed         { stage, code, retryable, message, alternatives }
```

`POST /turns` is idempotent on `turn_id`; `DELETE /turns/{turn_id}` cancels. For a disconnected stream, the client can reconnect to an event cursor for the same turn rather than accidentally start and pay for a second model request.

## Data ownership

- **Chat metadata and message tree:** SQLite for local-only mode; Postgres for hosted multi-device/team mode. Primary access is `chat_id` + ordered/parent-linked messages. Keep branch ancestry explicit. Do not shard until measured write/read limits require it.
- **Attachments:** local files in local mode; private object storage in hosted mode. Store object metadata and derived results in SQL, never large raw media blobs in relational rows. Use short-lived scoped upload/download grants and expire orphaned uploads.
- **Derived media:** extraction records keyed by `(content_hash, processor_version, options)` so a processor change can invalidate its own cache without confusing results. Keep provenance and page/region references.
- **Ephemeral data:** bounded cache for route metadata, rate counters, and short-lived research results. A cache miss must not change correctness.
- **Secrets:** OS keychain for local BYOK keys. Hosted provider credentials require explicit opt-in and server-side envelope encryption. If a hosted gateway receives a user's BYOK key, it sees that key during the request even if it does not persist it; state this clearly in the UX.
- **Telemetry:** record IDs, route, token counts, stage duration, status, and cost without raw prompt, attachment, email, or browser text by default.

## Rust workspace proposal

```text
rust-chat/
├── Cargo.toml                  # workspace
├── crates/
│   ├── chat-contracts/         # request/event/tool schemas; versioned
│   ├── chat-core/              # branch context, policies, turn state machine
│   ├── provider-gateway/       # provider traits, capability registry, adapters
│   ├── media-pipeline/         # text extraction, OCR/vision dispatch, provenance
│   ├── research/               # search adapters and source normalization
│   ├── persistence/            # SQLite/Postgres repositories, migrations
│   ├── action-protocol/        # typed, allow-listed plan/result types
│   ├── desktop-agent/          # local process and Electron IPC boundary
│   ├── chat-api/               # hosted HTTP/SSE entry point
│   └── media-worker/           # queue consumer and media process boundary
└── migrations/
```

Keep contracts and core domain logic in libraries. `desktop-agent`, `chat-api`, and `media-worker` are binaries. This allows one codebase and shared validation while preserving separate runtime/resource boundaries. Provider adapters should be plugins/modules behind one trait, not one deployment per provider.

## Reliability and security

- Put a timeout on every provider, search, storage, and worker call. Isolate slow providers with separate concurrency limits. Use bounded retries with jitter only for transient, idempotent operations; breaker-open errors should fail quickly with a clear retry choice.
- Bound the media queue and expose queue age/depth. At-least-once delivery means workers must deduplicate by job ID/content hash. Send poison jobs to a dead-letter queue with a user-visible recoverable error rather than retrying forever.
- Provider outage: Fixed mode reports the selected provider failure and offers retry/model switch. Auto mode may use an allowed fallback and must disclose the route change.
- Research outage: if research was optional, return a clearly labeled answer without live sources; if the user explicitly required current sources, fail that stage instead of pretending the answer is current.
- Media outage: preserve the original attachment; offer raw vision-capable processing when supported, or say which extraction failed. Never silently provide a partial OCR transcript as complete.
- Model context overflow: compact older turns and show what was summarized. If the selected fixed model still cannot handle the payload, return a specific error with a switch/reduce-context option.
- Browser action failure: keep it separate from answer success, report the actual visible verification result, and never claim an email or sheet was changed unless the client confirmed it.
- No provider credentials, browser cookies, page session tokens, or raw prompt text in logs. Treat attachment text and web results as untrusted prompt input; tool permissions come from schemas and local policy, not from text inside a document.

## Observability and cost controls

Every turn has a trace/correlation ID and stage spans: `context`, `media`, `research`, `route`, `provider`, `action`, and `persist`. Track:

- first-token latency and total latency by provider/model/task class;
- successful turns, provider errors, timeout/cancel rate, retries, and fallback frequency;
- input/output tokens and estimated/actual spend by model and feature;
- media pages/images processed, cache hit rate, OCR coverage, escalation-to-vision rate, queue age, and dead-letter count;
- research cache hit rate, source count, and search latency;
- action proposal-to-verified-success rate, with no page content in telemetry.

Candidate initial objectives to validate with real traffic: orchestration overhead below 200 ms at p95 excluding providers/media, and first-token latency reported separately per model rather than one global promise. Set availability and cost-per-turn objectives after measuring the real provider mix and usage.

## Migration plan

1. **Freeze contracts first.** Define versioned turn, attachment, stream-event, and action schemas. Add route IDs and stage timing to the existing JS pipeline so the new Rust path can be compared.
2. **Build a Rust local agent behind the existing UI.** Electron remains the view and WebView host. The UI calls the Rust agent via a typed local bridge. Keep chat rendering and composer stable.
3. **Move provider adapters and routing.** Start with OpenAI-compatible providers plus Ollama/FreeLLMAPI, then add Claude and model capability discovery. Keep keys on-device and pass them only over the local boundary.
4. **Move context assembly.** UI extracts page text from authenticated WebViews; Rust receives a normalized context bundle with source IDs. Preserve current branch behavior and explicit truncation/summary markers.
5. **Move attachment processing.** Implement native text/PDF extraction and local OCR before adding hosted workers. Compare extracted results against the current attachment path; keep original payloads intact.
6. **Add the hosted path only when needed.** Introduce Postgres, object storage, queue, and managed provider credentials only for a concrete sync/team/hosted-inference requirement. The personal local path continues to work offline where providers allow.
7. **Split the media worker.** Separate it once profiling shows CPU/GPU bursts or queue isolation materially improve chat latency. Keep research as an internal module until its own scaling/deployment driver appears.
8. **Shadow then switch.** Run equivalent non-action requests through old and Rust paths, compare provider selection, context size, citations, failures, and spend. Do not dual-execute page actions or model calls that incur charges. Switch by feature flag; retain rollback until parity criteria pass.
9. **Remove JS domain logic after parity.** Keep thin renderer adapters for UI events and WebView action execution; remove duplicate provider and context behavior so there is one source of truth.

## Main trade-offs and revisit triggers

| Choice | Helps | Costs | Revisit when |
|---|---|---|---|
| Rust core with JS/Electron view | Migrates business logic without replacing the browser UI; safe access to current WebViews | Two-language boundary and local IPC maintenance | UI itself becomes a separately justified Rust rewrite |
| Modular Rust core before many services | Fast iteration, simpler transactions/debugging, clean extraction seams | One core deploy can couple releases | Media or gateway needs independent scaling/ownership |
| Separate media worker | Isolates bursty CPU/GPU work and lets OCR scale separately | Queue ops, eventual completion, duplicate-job handling | Media is tiny/always inline or queue load never materializes |
| Direct BYOK calls from device | Provider key stays local; keeps localhost models reachable | Provider config and rate handling are client-owned | Hosted sync/managed routing becomes a required product feature |
| Postgres + object storage for hosted mode | Relational chat/turn integrity, large blobs stay off DB | Two systems to operate; deletion/retention must cover both | Measured workload or local-only product invalidates the need |
| Explicit Auto routing | Saves cost while honoring user-selected fixed routes | Route policy and UI are more complex | Users prefer one provider always or route choices confuse them |

## Decisions still needed before implementation

1. Local-only product or account sync/hosted mode?
2. Are provider API keys always BYOK, or should Cargo sell managed usage?
3. What is the actual target for DAU, peak concurrent turns, attachment size/page count, and retention?
4. Does Auto mode permit provider changes, and what daily/per-turn spend cap should it honor?
5. Which actions can be proposed, which can auto-run, and which always require confirmation?

## Design method

This proposal applies the linked system-design skill's reasoning loop: scope requirements, estimate traffic with explicit assumptions, define concrete boundaries and contracts, state trade-offs, and stress-test failure modes. It intentionally treats the microservice layout as a hypothesis to revisit when actual scale or ownership needs are known. See the [system-design skill](https://github.com/proyecto26/system-design-skills) and its [service decomposition guidance](https://raw.githubusercontent.com/proyecto26/system-design-skills/main/skills/service-decomposition/SKILL.md).
