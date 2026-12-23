# Scheduled FDA catalog refresh

## Safety notices (#99)

The 2026-12-22 source spike verified the public
[Federal Register API](https://www.federalregister.gov/developers/documentation/api/v1).
The base endpoint is `https://www.federalregister.gov/api/v1/documents.json`.
All queries use `conditions[agencies][]=food-and-drug-administration`,
`conditions[publication_date][gte]=<previous safetyNotices.asOf>`,
`conditions[publication_date][lte]=<build UTC date>`, `order=oldest`, and
`per_page=1000`. The first run starts three calendar years earlier. The lower
bound is inclusive; overlap is deduplicated by document number. Terms are three
separate `conditions[term]` queries:

- `"withdrawal of approval" "new animal drug"`
- `"animal drug" "safety communication"`
- `"animal drug" recall`

The withdrawal query without date bounds returned 194 documents; adding
`conditions[type][]=NOTICE` returned 55. Production intentionally includes
rules too: many withdrawals appear in quarterly rules. In the first-run window
2023-12-22 through 2026-12-22, the withdrawal query returned 14 hits. One is an
administrative medical-gas regulation, excluded by title classification. The
safety query returned zero. The recall query returned administrative results
but no classified animal-drug recall notices. Final live importer smoke:
13 retained withdrawal records, 3 unparseable/review records, 23 hashed inputs.
No live catalog was published during this spike.

Requested `fields[]`: `document_number`, `title`, `publication_date`, `type`,
`cfr_references`, `abstract`, `full_text_xml_url`, `html_url`. API dates are ISO
calendar dates; CFR references are arrays; summaries copy the abstract exactly.
The importer follows every `next_page_url` and verifies counts/page totals.
The API omits `next_page_url` on the final page; zero-hit responses can contain
only `description` and `count`. HTTP errors, incomplete pagination, malformed
JSON/schema/XML, missing fixture pages or failed XML downloads stop publication.
Only HTTPS Federal Register URLs are followed, with redirects refused.

Application numbers appear as `NADA 141-389` in narrative text (2024-24106),
or bare `047-955`, `200-408`, etc. in withdrawal tables (2026-13716). Mixed rules
also contain **approved** application numbers, so only their explicit
“Withdrawal(s) of Approval” section is parsed. CFR references never cause a
withdrawal. Applications absent from the catalog, partial matches and empty
application lists remain in `diff.notices.unmatched`, with CFR references.
New unmatched withdrawals create `kind: "unmatched-withdrawal"` disagreements.
Partial withdrawals, corrections and a withdrawal title without a withdrawal
section are retained without applying application matches, counted unparseable
(threshold zero), and held by the existing auto-merge gates for human review.
Examples found live: corrections 2025-18217 and 2026-11104; title-only 2026-07500.
Proposals to withdraw are safety communications, not completed withdrawals.

The [CVM safety page](https://www.fda.gov/animal-veterinary/safety-health),
[product safety information](https://www.fda.gov/animal-veterinary/safety-health/product-safety-information)
and [recalls and withdrawals](https://www.fda.gov/animal-veterinary/safety-health/recalls-withdrawals)
returned HTTP 200 HTML. No structured notice export was verified from these
pages; they are not scraped or imported. The attempted withdrawn-approval URL
`https://www.fda.gov/animal-veterinary/safety-health/withdrawal-approval-new-animal-drug-applications`
returned 404. [openFDA's API index](https://open.fda.gov/apis/) exposes animal
adverse events, not an animal recall/enforcement endpoint; the probe
`https://api.fda.gov/animalandveterinary/enforcement.json?limit=1` returned
`Cannot GET`. These unverified sources are omitted. Consequently this importer
does **not** claim complete coverage of CVM web-only communications or recalls.
Adding a verified government structured source and real safety/recall fixtures
remains a future source-integration step; normalized attachment logic supports
both kinds now and uses explicitly synthetic unit cases.

Live full builds run safety imports automatically. For a fully offline check:

```sh
node scripts/build-catalog.js --from <ecfr-fixtures> --as-of 2026-12-22 --notices-from test/fixtures/safety-notices --out <temporary-directory>
node scripts/importers/safety-notices.js --from test/fixtures/safety-notices --as-of 2026-12-22
```

Fixture directories supply a trimmed aggregate `page-1.json`, any following
`page-N.json`, and `<document_number>.xml`. The live importer queries all three
terms; the fixture aggregate exercises the same parser/application path without
network access. `sources.safetyNotices` records asOf, since, query URL(s), input
SHA-256 hashes and recordCount. `diff.importers.safetyNotices` records status,
records, unparseable and unparseableThreshold. Offline builds without fixtures
and DEA-only builds retain prior safety state/provenance and report the importer
disabled, which holds auto-merge for review. Earlier matched notices and
withdrawals survive incremental rebuilds; unresolved notices stay in the diff.
`catalogVersion` and `previousCatalogVersion` are emitted on every build.

The shipped catalog only gains empty `notices` arrays and an explicit disabled
safety-source manifest entry. Owner review of a live refresh is still required
before publishing real notices, particularly while Green Book application
matching is disabled. The tools return notices; the Rx brain requires relevant
notice cautions and allows `source: "label"` only for exact summary excerpts
(validator acceptance is shared contract K1, implemented by #83).

The FDA catalog refresh workflow runs on main at 06:00 America/New_York on January 1–8 (11:00 UTC) and July 1–8 (10:00 UTC). Days 2–8 retry the same cycle. Scheduled Actions can be delayed by GitHub. A cycle completes when main's catalog-manifest.json has that catalogVersion or a newer one, or an open PR targets main from catalog/refresh-YYYY-MM. One concurrency group serializes runs; completed cycles skip installation, building and publishing.

The workflow builds with Node 24, stamps the manifest catalogVersion with the refresh cycle, runs npm test, and commits catalog outputs and labels under agent-home/rx to the cycle branch. Source asOf dates remain the actual FDA publication dates, which can be in the prior month; the cycle version ensures a merged PR still suppresses retries. The PR body is catalog-diff.md and its title lists source asOf dates. It publishes even when drug content is unchanged. The clinic server makes no outbound requests. Diff JSON and build/test logs are uploaded with 400-day retention; configure the repository/organization artifact retention limit to permit 400 days (GitHub's allowed maximum depends on repository visibility and policy).

## Owner setup (#101)

Create and install a dedicated GitHub App on this repository, with repository contents read/write, pull requests read/write, issues read/write and metadata read. Store the App ID as repository variable REFRESH_APP_ID and a generated private key as Actions secret REFRESH_APP_PRIVATE_KEY. Ensure repository rules allow this App to push catalog branches and create PRs, and that the P1 issue label exists. The workflow requests an installation token using actions/create-github-app-token; checkout credentials are disabled and gh configures Git with that same App token. Missing configuration fails explicitly with no alternate write token. App-authored PRs should trigger ci.yml; verify this after setup.

## Manual dry run

In Actions, select FDA catalog refresh → Run workflow, select the workflow branch, set cycle to e.g. 2027-07 and dry-run to true. The workflow checks out main, builds/tests even if that cycle already completed, and uploads the diff/log without pushing, opening PRs or filing failure issues. The App configuration is required even for dry runs because the cycle check reads PRs. Use the intended cycle for normal publishing: a manual cycle becomes the manifest version, while source asOf dates remain unchanged.

For local fixture checks, use `node scripts/build-catalog.js --from <fixture-directory> --as-of YYYY-MM-DD --out <temporary-directory>`; this avoids FDA network requests and modifying the bundled catalog. Status can be inspected with `node scripts/refresh-cycle.js status --cycle 2027-07`; it needs gh read access. The date-sensitive command accepts `--date 2027-07-08T10:00:00Z` for deterministic final-retry checks.

## Failure handling

Earlier failures remain red in Actions. On January/July 8 in Eastern time, a failed non-dry run searches all issues for the exact title FDA catalog refresh YYYY-MM failed, then creates a P1 issue or comments on the matching issue (including a closed one). The body contains source/stage, the tail of the build/test error log and the run URL. Concurrency prevents simultaneous duplicate creation. A missing/invalid App token cannot file an issue; inspect Actions and repair #101 configuration. Live final-day failure reporting and App-triggered CI require owner verification; local tests fake the gh boundary and never write to GitHub.

## Green Book source

Spike checked 2026-12-22 for #97. FDA's [Green Book overview](https://www.fda.gov/animal-veterinary/products/approved-animal-drug-products-green-book) states that the entire book is updated monthly and links to [Animal Drugs @ FDA](https://animaldrugsatfda.fda.gov/adafda/views/). The indexed FDA landing page advertises Excel exports for sections 1.1 (trade names and sponsors, ordered by trade name), 1.2 (ordered by application number), 2 (active ingredients), and 6 (voluntary withdrawals), alongside the other reports. These are evidence of machine-readable exports, but not yet a verified downloadable edition or schema.

Direct HTTPS and HTTP requests from this workspace to Animal Drugs @ FDA returned `curl: (56) Recv failure: Connection reset by peer`. The web reader returned only the JavaScript application shell; it did not expose export URLs. The coordinator independently confirmed `ERR_CONNECTION_RESET` with Chrome. No edition was downloaded, so no edition date, record count, source hash, or fixture provenance is asserted. Exact export fields, cross-report join keys, species coverage, current file format, and source-specific reuse terms remain unverified. Coordinator decision `msg_73d1616ac99a` authorized a provisional CSV importer with synthetic fixtures and the source disabled by default. No scraper was introduced.

### Provisional CSV interface and explicit opt-in

The importer accepts UTF-8 CSV only (including BOM, CRLF, quoted commas, escaped quotes and multiline fields). XLS/XLSX is rejected; there is no spreadsheet dependency. The following **expected** header map is deliberately strict and has **not** been verified against an actual FDA export. Every listed header except `CFR` is required; unknown/duplicate headers, missing columns, malformed rows and unknown application types/statuses reject the whole import. No header aliases or guessed positions are accepted.

| CSV column | Parsed field | Expected values |
| --- | --- | --- |
| Application Number | applicationNumber | Six digits with hyphen: `141-123` |
| Application Type | type | `NADA`, `ANADA`, `CNADA` |
| Trade Name | tradeName | Nonempty product name |
| Active Ingredients | ingredients | Nonempty exact ingredient names, separated with `;` |
| Sponsor | sponsor | Nonempty sponsor name |
| Species | species | Species names separated with `;`; may be empty if unavailable |
| Status | status | `approved`, `withdrawn`, `conditionally-approved` |
| CFR (optional) | cfr | `520.1234` or `21 CFR 520.1234`; empty means no citation |

Application number/type are preserved. Matching uses an explicit CFR citation first (an absent cited section stays unmatched), otherwise an exact entire ingredient list plus an exact sponsor name's six-digit labeler code from 21 CFR 510.600. Case, whitespace and name punctuation are normalized; substring, salt stripping and fuzzy matches are forbidden. The drug section must cite the code inside its Sponsor(s) clause. The provisional 510.600 reader expects eCFR `DIV8 N="510.600"` table rows with sponsor and code cells; actual current table structure must also be checked before enablement. A matched application can apply to multiple labeled CFR sections. Green Book status never overwrites CFR status. Unmatched rows are retained in `crossCheck`; only newly approved one-source rows and status conflicts enter `sourceDisagreements`. Previous unmatched identities come from the preceding diff, so retain that file when comparing refreshes.

The build runs no Green Book network requests unless `--green-book <file.csv|public-https-FDA-url>` or `GREEN_BOOK_SOURCE` is supplied. Opt-in also requires `--green-book-as-of YYYY-MM-DD` or `GREEN_BOOK_AS_OF`, representing the source edition's date, not the fetch date. A remote source must be HTTPS on FDA.gov; redirects are rejected. Download, header, sponsor-table or 80%-of-previous-manifest record-floor failures occur before any output is staged. Successful imports record exact CSV SHA256 bytes and a separate sponsor-table hash/date. `fetchedAt` is null for local files. The build prints the record match rate and emits K1 counts and cross-check details in JSON and Markdown.

Offline example, using explicitly **synthetic** input, a local eCFR fixture directory and a temporary output directory:

```sh
node scripts/build-catalog.js --from <ecfr-fixture-dir> --as-of 2026-12-01 --green-book test/fixtures/green-book-synthetic.csv --green-book-as-of 2026-12-01 --labelers-from test/fixtures/green-book-synthetic-labelers.xml --out <temporary-directory>
node scripts/importers/green-book.js --from test/fixtures/green-book-synthetic.csv --as-of 2026-12-01 --previous-count 5
```

Local source builds default the sponsor table to `<ecfr-fixture-dir>/part510.xml`; `--labelers-from` overrides it. A live build fetches the pinned eCFR 510.600 section. All automated tests use local synthetic bytes or injected failed-fetch functions; no test fetches FDA data. Synthetic fixture dates and names must never be presented as real edition provenance.

When disabled, the manifest has `sources.greenBook = { status: "disabled", reason: "source not verified (#97)" }`, the diff has `sourceDisagreements: []` and `importers.greenBook` with the same disabled status/reason, and catalog drugs have empty `applications`. The #101 gate must hold this disabled cross-check for review; an empty disagreement array alone does not mean sources agree. The bundled catalog was only given empty application arrays; its existing CFR data, dates and DEA annotations were preserved.

### eCFR parse coverage

Every new XML import counts non-reserved section candidates that the existing parser omitted, emits their section numbers in `importers.ecfr.skipped`, and reports `status: "ok"`, parsed `records`, `unparseable` and `unparseableThreshold: 0`. Reserved sections are intentionally excluded. This observes omissions without changing the parser's behavior. A non-reserved section with no heading/name or no paragraphs is omitted by that parser and is reported for review. Successful strict CSV parses likewise report zero unparseable rows with threshold zero; malformed rows abort the build.

The historical eCFR baseline is **unknown**: the committed 589-section catalog's manifest says original raw inputs were not retained. Attempts to download pinned 2026-12-17 eCFR XML here returned HTTP 406. Zero is therefore a **provisional review threshold**, not a measured assertion about the old source. The first real refresh with any omitted section will be held by the #101 gate. Builds reusing the committed catalog (including `--dea-only`) publish `importers.ecfr = { status: "unknown", reason: "raw eCFR XML not retained" }`, never an invented zero. A test import of 105 valid synthetic sections plus five malformed non-reserved sections reports exactly five skips; five reserved sections are excluded.

### Owner verification before production enablement

1. From a network reaching Animal Drugs @ FDA, download a complete monthly edition using its public Excel/CSV export and retain the URL, actual publication date, exact bytes and SHA256. Check the active-ingredient and withdrawal reports and their join keys; the book is spread across reports, so do not assume one export covers them all.
2. Confirm the exact columns, application-number/type representation, status vocabulary, species coverage, report completeness, CSV conversion/export behavior and current 510.600 sponsor/code table. Adjust the explicit header map and parser if necessary; retain strict rejection of unrecognized schemas.
3. Read and record FDA's applicable reuse terms and notices. No source-specific licence has been verified by this spike; do not infer one from a third-party listing.
4. Trim the downloaded edition into a provenance-labelled **real** fixture, including withdrawal and matching cases where available. Keep the synthetic fixtures labelled synthetic. Verify count-floor behavior against the actual full edition and document its record-count baseline.
5. Fetch and retain all five pinned eCFR XML parts, measure and list every skipped non-reserved section and its reason, then establish a reviewed baseline threshold if nonzero. Do not silently increase the threshold to pass a gate.
6. Run all tests and both eval replays, review match rate and every disagreement/unmatched row, then explicitly configure the verified Green Book source and edition date for refreshes. Until then keep it disabled and let the gate hold refresh PRs for human review.

## Auto-merge and repository setup

The workflow evaluates `scripts/catalog-gates.js --diff agent-home/rx/catalog-diff.json`
before publishing. Its Markdown report is included in the PR body and the results
are saved as `gates` in the committed JSON diff. A dedicated diff artifact is uploaded
before publishing; the PR body and merge commit link to it. The committed diff and
PR body remain the audit record after the artifact expires (400 days, subject to
repository policy).

The gates block when removed **plus withdrawn** exceeds 5% of the old count,
when the new count is below 500, when either source disagrees, or when any
importer's unparseable count exceeds its threshold. Exactly 5% and exactly 500
pass. Change `MIN_CATALOG_DRUGS` in the workflow to configure the floor consistently
at evaluation, publication and merge. Missing cross-check/importer fields or
malformed counts fail closed. Longstanding one-source rows in `crossCheck` are
reported without tripping a gate. An importer with a status other than `ok` (or
absent status with valid counts) trips source disagreement. In particular, while
the Green Book source is disabled, **every refresh requires review**; an empty
disagreement array does not mean the cross-check ran.

A blocked PR gets `catalog-needs-review` (created if necessary) and a gate-report
comment. If auto-merge was enabled previously, it is disabled first. A clean diff
is re-evaluated after publishing, then the workflow reads `allow_auto_merge` and
main's required PR/check rules. Missing settings, missing required checks or an
unreadable API response produce the label and the comment
`repository not set up for auto-merge (#101)`. Only verified setup enables
`gh pr merge --auto --merge`, using the refresh App token. There is no direct or
administrator merge fallback. Failed or pending required CI checks therefore
leave the PR unmerged. Dry runs upload reports but skip all publish, label,
comment and merge writes.

**Owner actions only: the commands below are instructions, not setup performed by
the development worker.** Create a GitHub App named `vet-catalog-refresh`, install
it only on this repository, and grant `contents: write`, `pull_requests: write`,
`issues: write`, `metadata: read`. Configure `vars.REFRESH_APP_ID` and
`secrets.REFRESH_APP_PRIVATE_KEY` as described above. Do not give this App a ruleset
bypass or administration write permission. Use the active ruleset below with
the stated permissions. Legacy branch protection is also recognized when its
GET endpoint is readable; that endpoint requires an additional Administration
read permission. The [active branch rules endpoint](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)
needs only Metadata read; [legacy protection](https://docs.github.com/en/rest/branches/branch-protection#get-branch-protection)
needs Administration read.

As a repository administrator, enable auto-merge with this exact command:

```sh
gh api --method PATCH repos/jbaker7989/VetManagementService -F allow_auto_merge=true
```

Save the following JSON as `catalog-main-ruleset.json`. The check names are the
actual pull-request jobs in `ci.yml`: `test`, `eval`, `docker`, `audit`. GitHub check
contexts use job names, not the workflow display prefix (`CI /`). There is no
browser job in the current workflow. `REQUIRED_CATALOG_CHECKS` in
`lib/rx/refreshCycle.js` continues to verify the original minimum setup checks
(`test`, `eval`, `docker`). The owner must also require `audit`: a new high or
critical dependency advisory then holds refresh PRs as well. See
[dependency audit triage](dependency-audit.md).

```json
{
  "name": "main requires PR and CI",
  "target": "branch",
  "enforcement": "active",
  "bypass_actors": [],
  "conditions": { "ref_name": { "include": ["refs/heads/main"], "exclude": [] } },
  "rules": [
    { "type": "pull_request", "parameters": {
      "required_approving_review_count": 0,
      "dismiss_stale_reviews_on_push": false,
      "require_code_owner_review": false,
      "require_last_push_approval": false,
      "required_review_thread_resolution": false
    } },
    { "type": "required_status_checks", "parameters": {
      "strict_required_status_checks_policy": true,
      "required_status_checks": [
        { "context": "test" }, { "context": "eval" }, { "context": "docker" }, { "context": "audit" }
      ]
    } }
  ]
}
```

Inspect existing rules first; create once, or update the matching ruleset by ID
instead of creating duplicates:

```sh
gh api repos/jbaker7989/VetManagementService/rulesets
gh api --method POST repos/jbaker7989/VetManagementService/rulesets --input catalog-main-ruleset.json
# To update instead, replace RULESET_ID with the matching numeric ID:
gh api --method PUT repos/jbaker7989/VetManagementService/rulesets/RULESET_ID --input catalog-main-ruleset.json
# Read-only verification:
gh api repos/jbaker7989/VetManagementService --jq .allow_auto_merge
gh api repos/jbaker7989/VetManagementService/rules/branches/main --paginate
```

This also affects human PRs: every change to main must use a PR and pass all
required CI checks, while zero approvals are required. Additional organizational
rules or reviewer requirements can still prevent automatic merging. Existing
rules must not give the refresh App a bypass of these checks. The owner should
verify on a real refresh PR that the App triggers `ci.yml`, that a failing check
prevents merging, and that the resulting App-authored merge triggers `cd.yml`.
These live checks require installed credentials/settings and are not simulated
by changing the repository from a development worker.

**Residual risk:** a gate cannot catch label text changes that remove nothing.
These gates are coarse structural checks; a clinically significant dose,
indication or warning edit can pass them. The full diff remains available for
review, and CI/Rx evaluation remains required.
