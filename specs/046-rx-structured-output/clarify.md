# Clarifications

- The binding plan drops invalid individual options without retrying; retries apply to whole-response errors.
- A response whose options are all rejected retains noApprovedOption=false: rejection does not prove that no approved treatment exists.
- rxOnly maps to the catalog's prescriptionOnly field. Accepted names, routes, species lists and citations come from the catalog.
- Route and label-sourced cautions are also checked, preventing unverified label assertions.
- Detailed rejection reasons are protected text in the validation row. Audit metadata retains the existing closed vocabulary (reason rejected/invalid), count and attempt; its target links to the full evidence and its runId links to the workflow.
- The existing server owns the off switch; this story supplies the other consult failure codes without editing server.js.

- Empty output is invalid JSON, so it must be logged exactly and retried. A minimal response-only empty-content exception in agentMessages.js enables this without relaxing request/error/validation requirements.
