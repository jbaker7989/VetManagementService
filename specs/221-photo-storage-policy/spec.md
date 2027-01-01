# Feature specification · IMG-01 patient photo storage policy

Issue [#221](https://github.com/jbaker7989/VetManagementService/issues/221), under [#220](https://github.com/jbaker7989/VetManagementService/issues/220). The acceptance criteria below follow the issue's checkbox order.

## User story

As the product owner, I want one written decision on storing and protecting patient photos so every later photo story implements the same rules.

| ID | Acceptance criterion |
| --- | --- |
| AC1 | Publish an ADR under `docs/devops/` selecting database bytes or S3-compatible objects plus database references. Rule out local disk for stateless replicas and #144. |
| AC2 | Fix JPEG, PNG, WebP and HEIC intake, HEIC conversion, upload byte ceiling, maximum stored resolution and thumbnail size. |
| AC3 | Decide where metadata is stripped and images are re-encoded. The server must verify and sanitize every input independently of the browser. |
| AC4 | Treat clinical photos as medical records under the same retention and archive rules as visits. Record any required deployment approval. |
| AC5 | Exclude photo content from model providers unless separately decided under #193. |
| AC6 | Estimate annual per-clinic growth and quantify the effects on application snapshots, database backups and restore time. |

The ADR and a deterministic repository policy check are deliverables. Photo schemas, migrations, endpoints, image processing, model request changes, archive activation and real providers are outside this story.
