# FlowDoc Service

Service `0.6.5` pins Core `0.6.2` source `20fd3b9`
for date fields, tables in body columns and incremental table layout. Build the Preview image with the Frontend Browser Worker
generated from the same Core source. Personal workspaces advertise
`X-FlowDoc-Column-Tables` on the font catalog and draft reads only when
body columns are enabled, the renderer is ready, both Core identities match
and the pinned package declares `bodyColumnTables`.

The first Service v0.6.0 snapshot (352260c, Core 0.5.6 at db89351) is preserved at `archive/service-v0.6.0-first`. Check `vendor/manifest.json` at that archived ref when rebuilding an existing installation.

The exact Linux Core archive and checksum are recorded in `vendor/manifest.json`.
It accepts model20 only and requires migrations through 065. Models18/19 need
explicit offline conversion into a new namespace; no automatic rewrite or
deletion is performed. M1 preserves Menu textboxes while correcting eligible
merged Module label insets. Native DOCX continuation labels are still not
repeated, and general Word pagination/font fallback is not certified. This
integration keeps the existing model. Before switching images,
back up the database and files together and drain work pinned to the previous renderer.
Pending tasks and font snapshots retain the checksum recorded at creation.

For the0.5.2→0.5.5 update, read [update preparation](docs/usage.md#อัปเดตจาก052-เป็น055-เตรียมก่อนติดตั้ง).
Use a new model20 DB/storage namespace; migration029 refuses legacy graphs and
is not an automatic converter. One transaction covers all pending migrations
in each migrate invocation; a029 refusal rolls back changes in that invocation,
not migrations committed by earlier runs. Restore a matched backup/image/config in an isolated
namespace, never with old binaries against an upgraded DB. The Oracle-tested
512MiB worker guarantee requires a separately prepared host broker/cgroup
deployment and required isolation mode; existing Compose does not provision it.
For an existing installation, follow the
[upgrade and rollback checklist](docs/usage.md#อัปเกรดเป็น-migration-065).
For the optional embedded Editor, see the
[Workspace integration settings](docs/usage.md#editor-ใน-iframe).
For Company PDF Import with local OCR and registered forms, see the
[Company Import runtime and settings](docs/usage.md#นำเข้า-pdf-ใน-workspace).
Use the matching Model 20 FlowDocMake profile documented in Project Control.
Git publication and runtime installation are separate steps.

## Service 0.6.5 and Core 0.6.2

This candidate pins Core `0.6.2` through `vendor/manifest.json`; verify its checksum
before building. It includes native DOCX vertical merges, borderless tables,
final-Area alignment and native cell-margin adaptation. Full Service acceptance
is recorded separately in Project Control, not inferred from Core tests.
PDF remains the default output. DOCX is opt-in; see the DOCX section below.
The Git tag identifies the delivery. See the usage guide before changing an installed renderer.
Sections explicitly describing0.5.0 below document the earlier delivery; the
current candidate package/archive identity is always `vendor/manifest.json`.

For a locally built private candidate use `FLOWDOC_REGISTRY_IMAGE=flowdoc-service:0.6.5`.
Set `FLOWDOC_REGISTRY_IMAGE` to the explicitly recorded integration image tag
or digest. The generic `:0.6.5` tag alone does not identify this candidate.
Apply migrations through 065 before starting this development candidate. Migration 031 adds per-consumer document version pins. For multipart document requests, an explicit Document-Version takes precedence over the consumer pin. With neither, the Service selects the latest published version.
Migration029 is candidate-only. It refuses legacy data without rewriting/deleting it; use a newly named model20 namespace for testing. Historical001–028 checksums remain unchanged.

Migrations 032–051 rename PostgreSQL columns in place. The document request,
response and Core definition fields keep their existing names. During migration
033, unassigned legacy templates and upload sessions use a known owner when one
can be resolved. Company A receives the remaining unassigned rows. An explicit
owner that cannot be resolved stops the migration and rolls back its changes.
New rows have no Company A default.

Use the matching Service image and CLI for the migration. Rehearse against a
restored copy of the database and its storage first. After upgrading, verify
that a second migration applies no files and check document creation, PDF and
DOCX output, and Workspace membership on the resulting schema. To roll back,
restore the database, storage, configuration and image from the same backup.

For the Workspace web app, follow the [Workspace image build and run instructions](docs/usage.md#สร้างอิมเมจเว็บ-workspace-พร้อม-preview).
Use the optional Workspace session cookie suffix when multiple HTTPS deployments share a hostname.
Build the Workspace image using the Service and Frontend checkouts for the same deployment.

The Workspace OpenAPI uses Workspace API keys for search, catalog counts,
template details, published versions and Schema. Service `0.6.2` retires
`POST /flowdoc/v1/templates/{templateId}/render` and the `withRenderAccess`
catalog count. Generate files through `POST /documents` with the document token.
Use `apiVersion` from Schema as `Document-Version` to select the same published template.

Use Frontend 0.1.5 for Workspace API Key membership, migration previews and
embedded draft review. Existing keys retain their direct grants until an
owner explicitly switches modes. A migration requires a fresh permission
comparison. Rollback reuses the same credential and the remaining direct
grants. Configure an embedded integration for transition before switching.
The server checks the current mode and permissions for each draft. Previously
issued sessions and tickets expire on a mode change.

Migration 065 adds per-key website settings for the embedded Editor. To let
a Workspace owner manage sites, set `ownerManagedOrigins` to `true` on that
integration. An empty `parentOrigins` list starts a delegated key closed to
all sites. Other integrations retain the server-defined list. Each launch
still requires one exact parent origin and an allowed template.
The optional `assignedTagsCustomer` on `GET /api/workspaces` identifies the
customer whose delegated tags the current account can manage. The roster
endpoint checks the same grant again. Workspace owners keep their separate
company tag controls. See [iframe setup](docs/usage.md#editor-ใน-iframe)
for the optional origin and user mappings.

### Manual/runtime boundaries before release

| Surface | Service 0.6.5 contract |
| --- | --- |
| Definitions | Model20 only; explicit ordered definition/instance-key calls |
| Default download base name | definition root defaultFileName, versioned with template |
| Per-call download base name | documents multipart payload root fileName; not a create-draft argument or business field |
| Format | existing Output-Format header; omitted/PDF stays PDF, DOCX opts in |
| Wire | multipart task events plus one binary part; verify bytes/hash and complete response |
| Client save path | chosen by client independently; Content-Disposition is server attachment metadata |
| Plugin | this lab pin does not update prepared or installed plugins; verify their archive identities separately |

See the matching usage guide for explicit image selection, development migration029
(the retained v0.5.2 release used026),
consistent DB/files backup and separately verified restore/post-install checks.
The earlier Thai wrapping integration used Core `898259a`. The date-field pin retains R1 prefix-fit measurement,
M1 merged-label inset mapping, and native text-run coalescing within
authored spans and unchanged XML limits; the exact archive is in manifest/lock.
Use the matching private model20 FlowDocMake candidate profile for that archive;
prepared/default0.3.1 and older candidate.2 have different frozen pins. Package
version0.5.6 alone is not sufficient to identify a matching runtime/plugin pair.
Check the Project Control candidate evidence before
promotion. A docs commit changes neither the installed image nor its pin.

Empty Area declarations: new20 records preserve the difference between an
omitted areaFormats field and an explicitly empty object, so Core fingerprints
round-trip exactly. Actual definitions remain normalized row-owned data; only
an empty presence marker may stay at root. This does not rewrite already-invalid
historical snapshots. Register a corrected new version rather than editing
immutable JSON, fingerprints or font references in storage.

The legacy contract's company/member row-group PDF example can exceed DOCX's
bounded reading-prefix relation: it reports DOCX_REQUIRED_RELATION_UNSUPPORTED
in both0.5.0 and0.5.2. It remains a PDF authoring example, not a DOCX capability
promise. Supported simple and I6 fixtures are verified separately; no renderer
guard or layout rule is relaxed for package acceptance.

### Output base names (introduced in0.5.2; migration026)

Templates may set `defaultFileName` beside `docKey`. The existing `/documents`
multipart `payload` JSON may set a root `fileName` beside `data` and `sections`:

```json
{"fileName":"CLIS Bangkok 2602S","data":{},"sections":[]}
```

This illustrates naming placement; supply the actual Section data required by
your template. `Doc-Key` remains an HTTP header. Use existing `Output-Format:
DOCX` to select DOCX; omitted or explicit PDF still selects PDF. Neither name
includes an extension: the chosen format adds `.pdf` or `.docx`.

Priority is a nonblank request name, the template default, then `document`.
Names are trimmed/NFC-normalized, at most200 Unicode code points and240 UTF-8
bytes; streamed request names also have a240-byte raw limit. Blank defaults are
unset. Non-string values, control/format characters, paths, Windows-forbidden
characters/device names, trailing dots and `.pdf`/`.docx` suffixes are rejected.

The default is frozen when the task is created; the final base name is frozen at
seal, before queueing. Later template edits do not rename existing tasks. Sealed
task lookup/output and artifact events expose `fileName` as a base name.
Attachment headers include the extension; Unicode names use `filename*` with an
ASCII `document` fallback. Clients must support `filename*` to display Thai names.
Internal UUID storage paths and Core business data/rendering stay unchanged.

Naming was introduced in migration026; this candidate requires migrations through 065. Historical sealed
tasks keep the old `document` base name. Existing authoring save/read and
immutable template registration retain the default. Authoring publication and
installation remain separately authorized operations. This candidate accepts20 only;18/19 require explicit offline conversion into a new namespace.
See the Project Control output-file-names plan dated2026-10-26 for current proof.

The B table profile `thickThinWideGap` now renders directly through the pinned
Core in PDF and DOCX. DOCX has an explicit unmerged, unshaded literal ASCII
profile with one-line body cells and authored header breaks; unsupported cases
fail instead of using a different border. Word edits may require regeneration;
intermediate-page closing borders remain an accepted limitation. Footer changes
are deferred. This source candidate does not update a running installation.

This model20-only candidate saves complete definitions through the existing
create/get/save/validate/preview authoring flow. Calls supply
`sections:[{sectionKey,instanceKey,data,header?,footer?}]` in caller order.
Definitions may repeat with distinct instance keys; unused definitions do not
render. A cover occurrence must be first and unique. Internal definition IDs
are not caller selectors. Section create/import and whole-template clone routes
and tools are retired; no unimplemented20 aliases are advertised. JSON does not
grant retained font rights or permission to forge server-owned origin metadata.

Fixed-height text is allowed at Section flow roots/top-level Area Formats and
fails on overflow. Area Format sizing.fixed separately retains its fitting
prefix. TOCs require explicit section/document scope, one per expanded scope;
Section scope belongs to an occurrence. Cell/repeat frames and nested Areas
remain prohibited. There is no automatic conversion, deployment or release.

## Authority Boundary

Owner: flowdoc-service. Repository-owned commands, storage and local operation.
Shared scope: ../flowdoc-project-control/docs/domains/flowdoc-export-mvp-r4-api-plan-2026-10-08.md.
Package version: 0.6.5. A release identity requires an annotated tag on the
snapshot branch; a package version alone does not establish release acceptance.
This package pins Core0.6.2 for streamed document tasks, group-label spans,
the bounded segmenter session, and opt-in font-height proposal/confirmation.
The exact file/checksum/source commit are in vendor/manifest.json. Installation
is separate from the Git release; this repository does not identify a running server.
The local HTTP API includes a legacy serial export processor,
temporary PDF lifecycle and JPEG/PNG resource preparation. Release/tag promotion
is separate. Font administration uses the CLI and scoped administrator permission;
an administrator UI and production scaling remain outside this slice.

Start with the Thai [usage guide](docs/usage.md): first PDF, draft publication,
API requests, uploads, Area examples, font administration/readiness and backup/upgrade.
It describes candidate 0.5.0; shared release status remains in Project Control.

## Local setup and acceptance

Task normalization: migration023 adds immutable normalization pins and
paginated image findings to migration022's task foundation. Internal `normalize`
uses the packed Core reader and file byte ranges; it never parses a whole payload
or Section into memory. Image keys are Section-local; anonymous occurrences stay
distinct. Unsupported/missing/conflicting images retain typed unavailable markers
and durable reasons, while unbound parts are discarded with accounted deletion.
JPEG/PNG signatures, closing markers, checksums and metadata/pixel bounds are
checked; full decoding/preparation belongs to the internal task processor below.
Normalization writes a private version1 artifact and remains at `validating`;
its summary is historical normalization evidence, not job/PDF readiness.

Task processing (migration024, Service0.5.0/Core0.5.0): `createTaskProcessing`
connects normalized task files to one immutable `flowdoc-task-job/1` child job.
Pass its hook to the existing serial `startProcessor({tasks: manager, ...})` and
stop the manager before the intake/pool. This adapter is not a public endpoint.
The authenticated `/documents` route uses this adapter; task credentials must be
explicitly enabled as described below. Admission pins the exact Core tarball, template version and font snapshot; the
normalized file digest is verified before bounded Core composition. Legacy
PreparedInput jobs, byte-return PDF limits and API capabilities stay unchanged.

The supported task worker is Linux/amd64 with the packaged Python runtime. One
owned process group prepares images serially, streams verified JPEG or deflated
RGB/alpha derivatives from private files, and emits64KiB acknowledged PDF chunks.
The parent reserves before writes. Font scratch has an exclusive conservative
window and inherited native per-file ceiling; no capacity is released before
actual process-group stop and file removal. A Windows task render fails closed.
Container supervision requires a child-reaping init: the supplied Compose services
enable `init: true`, including API entrypoint overrides. Direct `docker run` launches
must include `--init`; running Node as container PID1 is unsupported for task workers.
Cooperative abort closes native sessions; after a worker SIGKILL, init reaps its
orphaned children. Existing process-group stop and reservation checks still apply.
After building the candidate runtime image, `npm run check:process-reaping` checks
the Compose settings and real native-child cleanup, including forced worker death.
Set `FLOWDOC_REGISTRY_IMAGE` to that built candidate image when checking a private build.
Parent plus owned-group RSS is sampled: pause new decode at768MiB, terminate at
896MiB; deploy under a1GiB cgroup. Sampling is not proof of full workload peak RAM.
This candidate's trial storage pool is1.5GB; the planned10GB deployment is untested.

`execute` takes a trusted response adapter with `start`, awaited `write`, `end`
and `abort`. `end` must resolve only on transport finish; `abort` must close the
transport and settle pending writes. It sends bounded periodic JSON feedback and
one PDF in `multipart/mixed`. Two senders share the pool; later jobs wait safely.
Do not buffer the response in a production adapter. Success is recorded only
following confirmed finish before the original deadline. Disconnect/expiry safely
stops the child; complete originals remain until original expiry after failure,
while derivatives/scratch/unsent PDF are removed. Task events and usage survive.
Preparation failures preserve an exact Section/input locator, frame variant and
full affected count (bounded node-ID samples). Engine duplicate omissions are
suppressed only after those diagnostics commit. Immutable `generationSummary`
counts expanded image nodes before pagination, separately from normalization's
input-slot counts; repeated physical page-band placements remain Core layout
scope. Overall completeness stays partial when either phase reports omissions.
Successful delivery of a partial PDF does not claim all requested content exists.
Failed deletion stays charged and retries on sweep. No automatic render replay.

Task intake foundation: migration022 adds task identity, reservations,
file metadata, immutable events and terminal usage facts. The internal adapter in
`src/tasks` receives bounded multipart input into a private staging directory,
seals complete input, expires it after three hours from creation, and recovers
interrupted local writers. It starts a ten-second cleanup sweep when instantiated;
call its `stop()` before closing its pool. Trusted adapters supply credential and
template permissions; client actor references are attribution only.
Receipt alone does not validate Core input or create a PDF. The authenticated
`POST /documents` path now connects intake, normalization and processing as
described below; the isolated intake adapter alone does not start a job.

Install dependencies with `npm ci --ignore-scripts`; build with `npm run build`.
With Docker Desktop's Linux engine ready, run `npm run check:database`.
It uses a fresh isolated PostgreSQL18 volume/internal network, pinned images and
the manifest-pinned Core tarball, without published DB ports or host source mounts. It verifies
fresh migration, populated R3 upgrade/rollback, constraints, publication concurrency,
CLI editing, source-versus-snapshot PDF equality and restart persistence.
Results are in `artifacts/<run>/result.json`. Success stops the environment but
retains its volume/network/images. Failures leave inspection data. Generated
`compose.env` contains a local password; never distribute it with reports.
`npm test` requires a fresh dedicated DATABASE_URL after build. The isolated
DOCX candidate additionally requires the I6 fixture/output setup below. Tests
create isolated schemas and temporarily alter constraints; never use shared data.

For a persistent local registry, copy .env.example to .env and choose a random
URL-safe password. Compose defaults to `flowdoc-service:0.6.5` for the registry and
API and `flowdoc-service-tests:0.6.5` for verification. To use a custom build,
set `FLOWDOC_REGISTRY_IMAGE` and `FLOWDOC_VERIFY_IMAGE` to its image tags.
Apply migrations through 065 before
starting this package. For fonts/authoring, add the environment override in the
usage guide; base Compose does not pass those secrets to the API. Run:

```text
docker compose build registry
docker compose up -d --wait db
docker compose run --rm registry migrate
docker compose run --rm registry draft-import examples/srs-template.json
docker compose run --rm registry draft-show tpl-srs-table-trial
docker compose run --rm registry publish tpl-srs-table-trial first-publication
docker compose run --rm registry show srs-table-trial 1
docker compose stop
```

CLI returns a Result JSON envelope. To edit, save the `value` returned by
`draft-show` as a JSON file, retain its IDs and revision, edit payload/variables,
then invoke `draft-save <file>`. Mount only the input folder read-only into the
container when supplying a host file. Save returns the new revision; reload
before editing again. A stale revision is rejected. Import creates current once;
repeat import reports CURRENT_EXISTS so it cannot accidentally replace IDs.
Raw template import/registration use Core duplicate-key-aware validation.
ID-bearing draft-save also uses duplicate-key-aware parsing. Preserve unique
decoded JSON keys in raw template, draft and HTTP request input.

## Font-aware draft and job candidate

This candidate vendors Core 0.6.2 with its verified checksum in `vendor/manifest.json`.
Schema 1 retains the four verified Sarabun hashes. Schema 2 uses exact library
release/weight/style references. Save/get/validate return `fontReadiness` separately
from the saved revision: `ready`, `blocked` or `incomplete`, with `checkedScope`
of `styles` or `actual_input`. A saved draft may remain blocked; malformed font
grammar, ownership, revision and idempotency errors still reject the operation.
`POST /authoring/drafts/:id/clone` accepts sourceRevision, name, docKey and
idempotencyKey; retained font rights come from server-held revision provenance.

Admission checks actual composed characters through a temporary Core font specimen;
authored pagination remains the worker's responsibility. Jobs persist immutable
definition/input/renderer/font/license identities in the admission transaction.
Workers use those exact hashes even after retirement and check file bytes again.
An identical upload/preview retry returns its original job. Font failures cross
the child boundary as bounded codes without server paths. Font assets are read
from `FONT_STORAGE_DIR` (default `staging/fonts`); API and worker must share this
directory. Automatic fallback remains disabled; defaults never rewrite document references.

Run `npm run build` and `node scripts/checkFontLifecycle.mjs` for isolated DB/container
checks, queue persistence across DB restart and legacy rendering fixtures. Optional
`FONT_FIXTURE_DIR` points to the supplied IBM_Plex_Sans_Thai/Pridi/Sarabun folder.
Results and local test credentials are separate under `artifacts/<run>`; share only
the result/PDF files. Shared stage acceptance remains in Project Control.

The administrator HTTP candidate requires migrations through 065 and both
`FONT_ADMIN_TOKEN` (32–512 characters) and `FONT_ADMIN_PRINCIPAL`. Without them
admin routes stay disabled; a partial configuration or a token equal to
`AUTHORING_TOKEN` rejects startup. The authoring token receives 403 on admin
routes. Actor identity comes from configuration, never request JSON.

Under `/admin/fonts`, create families/imports/releases (201), stream each declared
TTF/license via PUT imports/:id/files/:clientKey, then inspect. Mutations use
requestId/reason and expectedRevision of the release; family default uses its own
revision. Full candidate PATCH permits preparing/needs_changes only. An optional
face conflictResolution contains reason/sourceWeight/approvedWeight; Service
records the reviewer while preserving immutable source metadata.

Submit-review requires a resolved normal 400 and the current manifestDigest.
Run/approve requests carry that digest and the parent release revision. Every
face produces a real Thai/English specimen according to languageScope, with
original hash/license checks and pinned renderer/test-suite identities. Read the
report and its authenticated `/reviews/:id/artifacts/:hash` PDFs; approve with
reportDigest and all artifactHashes only after visual/source/license review.
Rendering alone leaves in_review. Approval makes ready; explicit activate makes
active. Any withdrawal/edit invalidates the previous result. Review preview uses
`/reviews/:id/previews` with purpose=font-review, reviewId and manifestDigest;
ordinary authoring previews cannot render preparing/in_review/ready releases.

Set family defaults explicitly to an active same-family release or null. Retiring
a current default requires expectedFamilyRevision and exactly one replacement
release or clearDefault=true in the same transaction. Existing references/jobs
retain their original font. Reactivation keeps retired eligibility during a new
review of the immutable original set. Activated members remain immutable forever.
Deletion tombstones only never-active preparing releases without review/reference
history; it preserves audit, shared files and version reservation. Admin reads
include bounded review/audit summaries. The font administrator CLI is `node dist/fonts/cli.js <command> --request <json-file>`.
Set FONT_ADMIN_BASE_URL and FONT_ADMIN_TOKEN in the operator environment; never
put tokens in arguments. Commands: import, import-inspect, family-create,
release-stage, release-edit, review-submit, review-withdraw, review-run,
review-approve, activate, retire, reactivation-review, default-set, release-delete,
show. Use id for the action target; show also needs entity=release/import/review.
Import uses files/licenseFiles entries {clientKey,path}; the client computes
actual length/hash, streams bytes, and returns the intake receipt. Source evidence
remains explicit. Inspect separately, then bind returned asset/evidence IDs.
A retry after inspection returns the original import identity; show reads current
state. Other action fields follow the administrator HTTP contract above.

The authenticated authoring catalog GET /authoring/fonts accepts cursor, limit
(1–100) and familyId. It returns active releases, exact available faces and
nextCursor. Defaults never rewrite document selections. The authoring MCP adds
get_font_catalog, get_draft_font_readiness and clone_template_draft only; it
contains no administrator commands. POST /authoring/drafts/:id/font-readiness
accepts expectedRevision and optional sampleRequest, resolves the owned saved
revision and server-held retained rights, and returns readiness separately.
Run `node scripts/checkFontTools.mjs` with FLOWDOCMAKE_PROJECT_ROOT pointing at
the candidate Project Control checkout for real CLI/API/installed-candidate MCP,
PDF and isolated database checks. The same operator review/approval requirement
applies. No Editor UI or deployment is established by this local candidate.


Changing a variable key keeps its ID. The existing Core key/path references in
fragments must also be updated by the author. Save allows unresolved content
refs; publish rejects them. Delete owned child rows from the record together:
removing a format also requires removing its schema/variables, and removing a
parent requires removing its children. No hidden text/reference cleanup occurs.
The SQL ownership FKs cascade. Area removal additionally prunes its owned
subformats, schemas, variables and placement; this is not generic reference cleanup.
New child entries require distinct UUID IDs; imported children/publication IDs
are allocated as v7 by DB. Existing IDs cannot move between owner schemas/kinds.

Publication takes an explicit request ID. Retrying the same template/request ID
returns the original version even after current changes. Use a new request ID for
an intentional new publication. The request token is scoped to the template.
A template lock serializes supported saves/publications/registration; callers
must not bypass these operations with arbitrary SQL edits during publication.
Examples are rebound to the selected publication version when assembling the
Core envelope. Master codes are string/object/array/image/link/area; object is only an envelope
or array item under Core's existing limits, not arbitrary nested-field support.

## Data and compatibility

Master variable_types uses numeric IDs 110001=string, 110002=object, 110003=array,
110004=image, 110005=link and 110006=area.
Current formats/schemas/variables are separately addressable. Each variable's
schema/parent scopes its key. Snapshot tables contain new IDs and owned JSONB
payloads. Snapshot relationships point to snapshot rows; master IDs stay the same.
Every table has created_at; editable current records have updated_at. No user IDs.

Migration 002 leaves original template/version IDs, stored definitions/fingerprints
and job pins unchanged. Legacy text template IDs remain compatible; they are not
silently converted to UUID. New child and newly registered/published version IDs
use v7. Historical source child identities did not exist: legacy imported/backfilled
snapshots have NULL source_* IDs. Real current publication records source IDs,
which remain provenance after current deletion and are not FK dependencies.

The original full definition_json is an immutable compatibility witness, not a
second editable template. Load validates it, assembles the snapshot rows and checks
the assembled fingerprint. Historical snapshots never load current content.
Migrations are checksummed and transactional with an advisory lock. Migration
002/009 application backfill runs after pending migrations within that transaction. Use the matching release
CLI to migrate, not an SQL file alone. Do not edit migrations after applying them
outside isolated development tests. Never reset existing DBs to make tests pass.

Legacy `register <raw-template.json>` retains explicit-version registration;
it atomically writes snapshot rows too. It initializes current only if absent,
and never replaces an edited current draft. `show <docKey> [version]` selects an
exact version or latest once. Jobs must retain the returned versionId.
No hard-delete command is exposed. Version rows cannot be updated/deleted through
ordinary operations; admins disabling triggers are outside this guarantee.

## Package boundary

This model20 development checkout installs Core `0.6.2` from
`vendor/flowdoc-core-0.6.2-20fd3b9.tgz`. Its SHA-256 is in `vendor/manifest.json`.
The old SDK is retained in offline evidence/Git, not as an active runtime archive.
Exact SHA256 and Core source commit are recorded in `vendor/manifest.json` and
the lockfile; earlier candidate archives remain immutable. Service0.5.0 uses
FlowDocMake0.3.0 with its0.5.0 pin; prepared Service0.5.2 uses FlowDocMake0.3.1
with its historical0.5.2 pin. The private model20 candidate targets0.5.5. Installation is separately authorized.
`/authoring/contract` advertises optional `groupLabelSpans`
v1 for model20/font schema1,2. Stored definitions and queued jobs retain
the declaration. Font snapshots pin this exact engine checksum; a different engine
cannot resume those jobs. Auto readiness includes generated ` (ต่อ)` in the label
face; fixed never continues. Job errors preserve bounded group context with
`group-label-does-not-fit`; fixed omission cursors reach status and PDF-save callers.
Its SHA256 and source commit are pinned in `vendor/manifest.json`;
`node scripts/verifyVendor.mjs` verifies the checksum. The package supports model20 only; explicit Format sizing
requires capability version2.
The lockfile pins dependencies. Linux runtime includes Node24, Python3.11/fontTools
and the Core-owned resources. Do not copy or fork Core validation/rendering logic.

## Release branches

Before preparing or promoting a release, follow the shared
[release rules and gates](../flowdoc-project-control/docs/domains/flowdoc-export-working-release-rules-draft-2026-10-09.md).
They also record the owner-authorized 2026-10-16 history repair; that exception
does not permit moving tags during normal releases.

`release` contains one snapshot commit per accepted version, identified by an
annotated `v<version>` tag. Never move released tags or replace published artifacts.
Development branches retain their detailed history. The first release has its own
root; subsequent snapshots must parent only the previous release commit. Never
merge or fast-forward development history into `release`; every reachable commit
must have its version tag on the remote, including commits through any additional parent. Record the
development source commit, verify candidate/release tree equality, and promote only
reviewed changes; do not merge unrelated histories blindly. Changes start on the
development branch and become a new release after affected checks pass.
Service versions are independent of Core versions. Every Service release pins the
exact Core artifact and checksum; changing Core requires verification of its Service
consumer. Send the snapshot branch and its annotated tag atomically, then verify
both remote targets. A development package version or a successful local installation
does not establish a release. Local release branches/tags do not publish images or deploy a public API.

Prepare this repo's `README.md` and `docs/usage.md` with the actual version,
Core pin, migrations, administrator setup, backup/recovery and post-install checks
before freezing the delivery candidate. Verify the vendored tarball with
`node scripts/verifyVendor.mjs`; retain its manifest/checksum with acceptance results.
The usage guide's upgrade procedure is preparation, not evidence that a new
deployment has passed. Complete the affected container/DB/PDF checks before promotion.


## Local export API

### Upload staging

Resource intake is separate from `/jobs`; accepted resources can be drawn in PDFs.
Migrate before starting the API; migration 004 adds
upload sessions/items. Compose persists source bytes in its separate staging volume.
Use `node examples/upload-client.mjs <local.png> image/png` against the running API.
POST `/uploads` declares a requestKey and items (key, source=upload, mediaType,
byteSize); URL items instead use source=url and url. Read the returned resourceId,
PUT binary to `/uploads/:id/items/:resourceId/content`, GET `/uploads/:id` to poll,
and POST `/uploads/:id/finalize` once every binary item has completed.
For small images, PUT `{data:"<base64>"}` to the item's `/base64` endpoint.

URL declarations are fetched during job resource preparation. ready means intake
is complete, not image decoding or rendering. HTTPS descriptors and every fetched
destination are checked by the preparation boundary described below. Completed item retries
must contain identical bytes; changed bytes conflict. Retry an interrupted item as a
whole file; byte-offset resume is unsupported. requestKey is local-service scoped.
Do not expose this unauthenticated localhost MVP publicly.

Trial limits: 50 MiB/file, 200 MiB/set, 20 items, 1 GiB reserved staging, 100 active
sets, two HTTP receive slots; small Base64 is at most 1 MiB decoded / 2 MiB JSON.
`UPLOAD_FILE_BYTES`, `UPLOAD_SET_BYTES`, `UPLOAD_STAGING_BYTES`, `UPLOAD_MAX_ITEMS`,
`UPLOAD_MAX_SESSIONS`, `UPLOAD_STREAMS`, `UPLOAD_BASE64_BYTES` configure these.
Binary data streams to disk; the limits are not a promise of decode/load capacity.

`UPLOAD_IDLE_MS` and `UPLOAD_READY_MS` default to one hour; `UPLOAD_ABSOLUTE_MS`
caps an open session at four hours. Only accepted byte progress renews idle time,
not polling. Request idle/total timeouts default to 60s/10min via
`UPLOAD_REQUEST_IDLE_MS` / `UPLOAD_REQUEST_MS`. Expiry retires bytes, then retains
minimal session/item metadata for 24h (`UPLOAD_METADATA_MS`) for bounded retry
identity. A requestKey may create a new set after that tombstone is purged.
`UPLOAD_STAGING_DIR` selects the owned root; never point it at unrelated files.
Interrupted receives become incomplete after recovery; missing finalized bytes
invalidate the set. Failed deletion retains quota until cleanup succeeds.
Finalized uploads are claimed by admitted jobs. Claimed source data is protected
through processing and for one hour after completion. PDF TTL is independent.

`npm run check:uploads` verifies actual large PNG intake and restart through a
separate server process; `check:database` also covers upload DB/HTTP/lifetime tests.
Artifacts retain experiment bytes/counts and server peak RSS, not a production SLA.

After migration and template publication/registration above, run `docker compose
up -d api`. It listens at http://127.0.0.1:3000 (override FLOWDOC_API_PORT).
No authentication is implemented in this localhost MVP; do not expose it publicly.

- GET /health: readiness.
- GET /templates/:docKey/contract?version=1: schemas and request examples.
- POST /jobs: send examples/srs-request.json; returns 202 and jobId.
- GET /jobs/:jobId: queued/running/succeeded/failed, warnings and available download URL.
- GET /jobs/:jobId/pdf: PDF; 409 if not successful, 410 after consumption/expiry.

Omitted request version selects latest once at admission; jobs keep that immutable
version. Validation errors do not create jobs. Jobs render serially in a child
process. One coordinator is supported; another fails startup. After interruption,
queued jobs continue and running jobs fail with PROCESS_INTERRUPTED; resubmit them.

`npm run check:api` builds an isolated deployment, exports three real PDFs, checks
consumption and restart recovery, and stops its containers. `check:database` runs
the full regression suite. Reports/PDFs remain in ignored artifacts directories.
These reports do not prove large-load capacity or full MVP acceptance.

### Output lifetime

Set these in .env for Compose; recreate api after changing configuration:

| Variable | Default | Meaning |
| --- | --- | --- |
| EXPORT_RETAIN_FILES | false | Delete output after successful HTTP transfer |
| EXPORT_FILE_TTL_HOURS | 24 | Retained output lifetime when retention is true |
| EXPORT_TEMP_FILE_TTL_HOURS | 24 | Unclaimed/default outputs and stale orphan lifetime |

Lifetimes are positive numbers up to 8760 hours, measured from output creation.
Policy is saved per output; changes apply to new outputs. Retained results permit
repeat downloads until expiry. Aborted transfers permit retry until expiry.
HTTP completion cannot prove that the client saved the file. Concurrent streams
already open can finish; no new streams start after retirement. Cleanup runs at
startup and every minute, excludes active streams and retries failed deletion.
Consumed/expired jobs stay succeeded, but no longer advertise a download URL.
The named output volume preserves pending results across restart, not permanently.

Direct server environment also supports EXPORT_OUTPUT_DIR (output), EXPORT_TEMP_DIR
(temp), EXPORT_BODY_LIMIT_BYTES (2097152), EXPORT_RENDER_TIMEOUT_MS (120000),
EXPORT_MAX_PDF_BYTES (52428800), HOST and PORT. Bounds reject oversized requests
or fail over-budget renders; they are not a large-document capacity guarantee.
The current renderer/runtime requires packaged Linux x64 dependencies.

### Image variable master

Migration 005 adds master 110004 (image), shared by current and version variables.
Image variables bind resource UUID strings in global/local scope; URL and
file intake remain upload sources, not separate variable types. Image variables are supported in array items and table cells. The configured server accepts image jobs with a finalized `uploadId`;
image field values are resource IDs from that upload. Missing/wrong-set references
are rejected before admission. Ordinary text/table jobs remain supported.

Migration 006 adds the internal upload/job ownership boundary. `enqueueWithUpload`
accepts already validated/pinned input and server-derived resource references;
it locks the finalized upload and inserts the job and claim in one transaction.
Identical retries return the existing job ID; different input/version conflicts.
The configured HTTP admission calls this boundary for image resources.

Claimed uploads report `claimed`, with `expiresAt: null` while queued/running.
Original files are protected through queueing/recovery and for one hour after
the job finishes. Cleanup then releases their bytes and later expires metadata.
Migration 007 stores actual processing stages/counts and processing warnings
separately from immutable accepted input. Poll `/jobs/:id` for `processing.stage`
(`preparing-resources`, `rendering`, `complete`, `failed`), `completed`, `total`,
and `warningCount`. Counts describe image slots, not estimated overall completion.

Preparation uses 200 DPI, proportional fit and no pixel upscaling. JPEG and PNG
alpha are supported; repeated source/target sizes reuse a prepared derivative.
Image block props accept optional `align: "left" | "center" | "right"` for the
frame within printable page width. Omission preserves left alignment. Images stay
centered within their frame; this does not enable text wrapping around images.
Bad images or blocked/unavailable URLs keep their frame blank with a warning.
Resource/decoder/output budgets can also skip an image. Poll warnings before
accepting the document. Shutdown or the five-minute preparation deadline fails
the job; each decode/download is limited to 30 seconds.

Originals live at the staging root; downloads and derivatives are owned by
`jobs/<job-id>` below it, with shared quota reserved before writes. A single
prepared image reserves up to 32 MiB while it is being produced; unused reservation
is released. Original data plus prepared files may use up to the set byte budget
plus 64 MiB, still bounded by shared staging capacity. PDF image resources are
limited to 20 derivatives and 64 MiB per job. Low custom staging limits can skip
images even when their compressed upload fits.

Remote images require HTTPS with public unicast destinations, no credentials or
forwarded authorization, at most three redirects, and at most 50 MiB per download.
Every destination is checked and its address pinned. Compose adds `image-egress`
to the API only; the DB remains on the internal network. Protected sources must
be downloaded by the caller and sent through upload intake. Deployments without
outbound access receive warnings for remote images.

`tests/uat-image-trial.mjs` runs a synthetic UAT report through live local HTTP
upload, finalize, job polling and PDF download. It requires an isolated database
and writes the PDF and a result report to `FLOWDOC_UAT_OUTPUT`. It uses no customer
data. These fixtures do not claim production capacity or all-image visual quality.

`tests/image-limits-trial.mjs` checks 40 MP JPEG/alpha PNG preparation, rejection
above the input/target pixel budgets and partial-file cleanup. Run with the packaged
verification image, `--network none --memory 512m --memory-swap 512m`, an output
mount at `FLOWDOC_LIMIT_OUTPUT`, and `--entrypoint node` followed by the script path.
It records cgroup peak memory including fixture generation, not decoder-only RSS.
This bounded serial probe is separate from the regular database suite.

## Model20 document contract

Only `nodeModelVersion:20` is accepted. Font schemaVersion1/2 remains independent.
Models4–19, Section maps, ID-addressed calls and legacy prepared/task contracts
are unsupported; changing a version number is not conversion. Migration029
refuses old graphs, snapshots or jobs. It never relabels or deletes them.

Definitions use UUID id, sectionKey, label/nameBase, an authored/blank source and
inputSchema, without legacy key/formats. Calls provide ordered occurrences with
sectionKey/instanceKey and data, optionally header/footer. Area values remain
ordered `{format,data}` arrays bound to explicit areaFormats owners. Use the
converted `examples/area-document-template.json` and matching request. Core owns
validation/rendering; document, style and resource caps remain unchanged.

## 0.3.0: queue admission, API client and memory changes

Service limits `queued` + `running` document jobs to
`JOB_MAX_OUTSTANDING` (default10, positive safe integer). With the serial
processor this allows one running plus nine waiting jobs. Set it in the server
or Compose environment and recreate the API after changing it. This is a local
backlog policy, not a measured ten-job throughput guarantee; use one consistent
setting for all callers sharing this service database.

A full queue returns HTTP503 with issue code `QUEUE_FULL`, without a new job or
upload claim. A finalized upload remains reusable until its normal expiry.
An identical upload-backed replay returns its existing job even when full;
changed input still conflicts. Completed/failed jobs no longer occupy a slot.
Upload stream saturation remains a separate429 `UPLOAD_BUSY` condition.

No automatic POST retry is provided: after an ambiguous connection failure the
first request may already have been accepted, especially for upload-free jobs
without general idempotency. Queue capacity does not bound request preparation
CPU, per-document RAM, queue wait time, or the size of retained historical jobs.
Version 0.3.0 includes this policy, processor crash/failure isolation checks,
and the local public-API example in `examples/api-client`. See the usage guide
for its one/two/six-request flow and failed-job handling.

Prepared jobs send only the document and required image input to the child.
Core validation and immutable snapshot integrity checks remain in place.
Apply migrations through 065 using the matching CLI before starting the API.

## Candidate model20 authoring tools

This local setup section describes the candidate implementation only. Shared
scope and acceptance: ../flowdoc-project-control/docs/domains/flowdoc-template-authoring-tools-plan.md.
It does not establish a connected AI host or release readiness.

After building and applying migrations through 065 to the intended development
database, start the Service with its existing database/output configuration plus
AUTHORING_TOKEN (a secret of at least 32 characters) and AUTHORING_PRINCIPAL
(a stable owner name; default local-owner). Authoring stays disabled without a
token. Keep HOST at 127.0.0.1 for this prototype. Do not expose the Service directly
to the internet; this is a single configured principal, not multi-tenant login.

Configure the MCP host to launch Node with the absolute path to
 dist/tools/server.js (or npm run tools:authoring from this checkout), using
AUTHORING_URL=http://127.0.0.1:3000 and the same AUTHORING_TOKEN in host-managed
secret environment configuration. The adapter uses stdio; credentials are never
tool arguments. The model host must support MCP resource reads to retrieve PDFs.
Only grant this tool server and reference-document reads to the authoring model;
adding MCP does not remove shell/SQL/filesystem tools already granted by its host.
No host settings or credentials are installed by this repository change.

Call get_authoring_contract first for the example definition/request and limits.
The required sequence is create_template_draft({name,docKey,idempotencyKey}) →
receive templateId/revision0 → update_template_draft({templateId,
expectedRevision:0,definition,idempotencyKey}) → validate_template({definition,
sampleRequest}) → preview_template_draft({templateId,expectedRevision,
sampleRequest,idempotencyKey}) → get_preview_status({jobId}) →
get_preview_pdf({jobId}). Read the returned flowdoc-preview resource for PDF bytes.
Set definition.templateId/docKey to the returned identity and definition.version=1;
draft revision is a separate concurrency token. Include globalSchema and all
Section/Format schemas in the complete definition. Internal database IDs are
assigned/reconciled by Service. Whole-definition saves can remove omitted content;
review the returned diff and reload after STALE_CURRENT.

For images use create_preview_upload, upload_preview_image and
finalize_preview_upload, then put the owned uploadId and returned resource IDs
in sampleRequest. MCP uploads accept PNG/JPEG base64 within advertised limits;
use a fresh upload for a changed preview. HTTP upload routes remain under the
same authoring authentication and ownership checks.

Preview jobs share the existing serial worker and outstanding-job limit. A
preview pins revision, definition, fingerprint and sample input without creating
a published version. Preview PDFs can be downloaded repeatedly until the existing
output TTL expires, even with EXPORT_RETAIN_FILES=false. Expiry does not erase
the draft. Successful authoring retry receipts/audit are retained until explicit
administrative database cleanup; they are not pruned on PDF expiry. A replay
returns the original job, so request a fresh preview with a new key after expiry.

There is no publish tool or authoring publish route. Human approval and a future
revision-bound publication operation are outside this implementation. Existing
administrative CLI permissions must not be given to the model.

The full Thai authoring regression is in examples/thai-authoring-template.json
and examples/thai-authoring-request.json. tests/thai-authoring-layout.test.mjs
uses the real renderer (requires the Linux runtime), not a mocked PDF response.
The fixture retains the original trial text; body12 uses lineHeightPt20 and
bold16 headings use28. The former18/24 values were below actual glyph/font height
for this input. Validation/composition is not a substitute for rendering preview.

## Format sizing development candidate

This candidate accepts model20 Format `sizing` (auto/fixed), with independent
fixed maximum heights per Area entry at Section flow roots. Each call reserves
min(declared height, current body remainder), including short/empty content.
Positive space shows fitting whole units; only zero space omits the frame.
Fixed never moves/retries omitted content. Definitions and saved
job snapshots retain sizing. `GET /authoring/contract` advertises `formatSizing`
v2 (diagnosticsVersion1); Area contract entries include explicitly selected sizing only. Partial PDFs
remain succeeded with structured FORMAT_* warnings. Status and stored warnings
retain diagnostics even if a later visible link/TOC to omitted content makes
the job fail (`LAYOUT_FAILED`, reason `omitted-destination`). Input data remains
complete and omission warnings are distinct from skipped input indices.
No migration or Area/request sizing field is introduced. Existing backup,
restore and installation steps still apply; this candidate is not installed.

## Opt-in streamed document tasks (Service0.5.0)

Core remains exactly0.5.0 from the pinned vendor archive; migration024 remains
latest. The new HTTP path is disabled unless `TASK_CREDENTIALS_FILE` names a private
JSON array of explicit `{token,ownerKey,principalId,docKeys,taskRead,billingSubjectKey?}`
mappings. Tokens are at least32 characters. No authoring/legacy token fallback or
client-reported identity is accepted. `TASK_STORAGE_DIR` selects private task storage;
the trial1.5GB quota and original creation+3h expiry remain. Linux/amd64 only.

`POST /documents` distinguishes multipart generation (`Doc-Key` once, payload JSON
first, optional JPEG/PNG parts named by original JSON Pointer) from bounded JSON
lookup (`{taskId,findingsCursor?,findingsLimit?}`). Missing taskId creates new work;
a supplied ID only reads its owned record, never resumes/downloads/regenerates it.
Creator reads its own work; other principals in that owner require taskRead.
Lookup does not renew expiry. Section assets cannot cross Section boundaries.

Without a queue selector, after complete receipt the same response streams task-v1 JSON events and one final
PDF part; early failures use JSON/status, late failures use a closed error envelope
before PDF or abort incomplete binary framing. A trusted proxy must stream rather
than buffer responses, preserve request size/time budgets and permit long uploads.
Success requires actual server transport finish and the conditional DB transition.
Client file save/hash and complete multipart framing are separately verified; they
do not prove the final DB receipt committed. Lookup can inspect that lasting record.

Queue addition in the prepared 0.5.0 candidate (not yet tagged or installed):
when the authenticated
contract advertises `documents.queue.mode: queue-v1`, multipart callers can send
`Task-Mode: queue-v1`. Continue uploading while reading early task/progress feedback;
an early HTTP response is not permission to truncate the request. Fast uploads may
finish before the caller receives its first feedback. Without that header, old
clients keep response-after-upload behavior.

The bounded trial separates ten outstanding tasks (including running/sending work)
from two intake/normalization pipelines, two document workers and two senders.
These are ceilings, not guaranteed simultaneous grants: RAM credits and shared
disk reservations may keep work waiting. Queue capability requires the checked
Linux cgroup profile (1 GiB hard RAM); the verified comparison used 2 CPU. Missing
or stale metrics fail closed; expiry stays three hours from creation, including
all waits. Legacy jobs take an exclusive turn. Source retention, cancellation,
backup/recovery and installation boundaries below remain unchanged. Shared trial
policy and evidence belong to Project Control's
`docs/domains/flowdoc-task-queue-concurrency-plan-2026-10-20.md`.

Use the operator override in the usage guide for the checked 1-GiB / 2-CPU queue
profile; base Compose does not impose that memory limit or enable task credentials.
The queue samples whole-cgroup RAM, including file cache and shared work, separately
from the legacy owned-process RSS guard above. It grants at most 768 MiB of
conservative credits, pauses at 832 MiB and stops work after sustained 896 MiB
pressure; stale/unreadable counters fail closed. Admission is bounded by disk
reservations as well as task count, so ten slots do not guarantee ten large inputs
will fit the 1.5-GB trial pool. This update adds no migration after 024.

Backup/recovery includes migrations and the private task storage directory. Startup
reconciles old leases and expiry; it never automatically resumes an abandoned job.
Do not edit applied migration bytes, expose credentials/storage paths, install or
promote this candidate as part of isolated development verification.

## Isolated DOCX integration candidate

This development checkout is governed by Project Control's
`flowdoc-docx-export-plan-2026-10-20.md`, I5/I6; it is not a release or an
installation authorization. The original0.5.0 integration used Core SHA256
`2bec67cf379d5913cd8d6881b7eeb973b7b4159b95231e07cd04db4faf1c43b1`;
that is historical evidence, not the current Core pin. Current version/hash/source
are in `vendor/manifest.json`. Retain old archives and run
`node scripts/verifyVendor.mjs` before building. Service 0.6.5 requires all
migrations through 065; the DOCX format addition itself was migration025.

For `POST /documents`, `Output-Format: DOCX` selects DOCX in both normal and
`Task-Mode: queue-v1` requests. Explicit `PDF` and an omitted header keep PDF.
DOCX uses the same template, business data and resource preparation, then a
separate Core writer. Its receipt has the DOCX MIME type, null page count,
`wordVerified:false`, required field refresh and buffered generation. The writer
is bounded to32MiB and transports bounded chunks; it is not constant-memory
streaming. Do not use PDF-only FlowDocMake task parsing for DOCX responses.
Unsupported required text/image relations still return an explicit DOCX capability
failure. For supported body image placements already diagnosed as unavailable,
Service passes a bounded placement selection through Core's
`docx-image-omissions/1` contract after durable diagnostics acknowledgements.
The resulting DOCX succeeds with partial completeness, retains the authored
frame and unaffected images, and contains no invented picture or PDF fallback.
Clients cannot select omissions through HTTP. Missing undeclared resources and
unsupported containers remain errors; direct Core callers remain strict by default.
Startup refuses a Core without the exact capability before acquiring a DB pool
or listener. The new private archive identity is recorded in the manifest and
lockfile; no published artifact is replaced and no migration is added here.
The previous complete-suite blocker is closed in this0.5.0 preparation:
581 tests pass,0 fail, with5 environment-specific optional font-height tests
not run. The18 mandatory paired I6 cases pass in the same complete run under
1GiB with init. Word/PDF layout acceptance remains bounded to the retained
examples and owner-accepted trials; no arbitrary-document fidelity claim.
Project Control records the exact evidence and accepted limitations.

### Isolated I6 test prerequisites

Run in a dedicated Linux test container with exactly1GiB memory.max: the current
queue coordinator requires that exact limit. A1.5GiB run does not qualify queue
capability. Use the reviewed OFL-licensed Bai Jamjuree files
`BaiJamjuree-Regular.ttf`, `BaiJamjuree-Bold.ttf`, `BaiJamjuree-Italic.ttf`,
`BaiJamjuree-BoldItalic.ttf` and `OFL.txt` in a read-only mounted folder. They are
external test inputs; the published Core package supplies the separate Sarabun set.
Create a writable proof folder before starting the mandatory18-case test. For
an already prepared isolated container/database, set:

```sh
export I6_FONT_DIR=/fixtures/BaiJamjuree
export FLOWDOC_TASK_PROOF_DIR=/tmp/flowdoc-i6-proof
export STAGE5_PLUGIN_ROOT=/candidate
export FLOWDOCMAKE_PLUGIN_ROOT=/candidate
mkdir -p "$FLOWDOC_TASK_PROOF_DIR"
node --input-type=module -e 'import fs from "node:fs"; import path from "node:path"; for (const n of ["Regular","Bold","Italic","BoldItalic"]) fs.accessSync(path.join(process.env.I6_FONT_DIR,"BaiJamjuree-"+n+".ttf")); fs.accessSync(path.join(process.env.I6_FONT_DIR,"OFL.txt")); fs.accessSync(process.env.FLOWDOC_TASK_PROOF_DIR,fs.constants.W_OK);'
node scripts/verifyVendor.mjs
npm run build
node dist/cli.js migrate
npm test -- --testTimeout 15000
```

DATABASE_URL must already name the dedicated disposable database. `/candidate`
must contain the separately built exact-pin FlowDocMake candidate, with installed
Service dependencies available to its entry; it does not refer to the installed
release plugin. When using Docker, mount the reviewed font folder read-only,
mount/create the writable proof directory, and pass these variables at `docker run`;
the default verification image does not bake in external fixture paths.
The15s checker budget accommodates the CLI test's5s connection timeout plus
child starts; it does not change any product deadline. These are reproducible
prerequisites, not by themselves a passing combined-suite result. The full0.5.0 combined run is recorded in Project Control; isolated file counts
and optional skips are still reported separately and never added as unique tests.
Use Docker --init (Compose already sets init:true) so native descendants are
reaped before worker credits and temporary storage are released. Mount the
reviewed0.2.7 task-client fixture at /legacy-plugin for its compatibility case;
never substitute the current client for that historical input. Run simultaneous
acceptance APIs against a separate database: schemas do not isolate advisory locks.
