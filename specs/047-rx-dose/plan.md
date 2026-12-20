# Plan

Write failing unit, real-store integration and HTTP intake end-to-end tests first.
Implement a conservative grammar and exact BigInt rational arithmetic without dependencies.
Use mg/kg as authoritative when a label provides rounded equivalent kg/lb rates; retain both.
Represent explicit alternative schedules as separate phases with null labels (never add them).
Read tablet strengths only from the Specifications block; return null when unsafe/unavailable.
Strip weightRecordedAt before store fingerprints and intake validation; do not backfill legacy data.
Run focused tests, full npm test and replay evaluation, then converge against every criterion.
Owned files follow the shared plan. Minimal extra files: intake stripping and required Spec Kit artifacts.
