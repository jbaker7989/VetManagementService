# Visit history dates (#93)

[GitHub issue #93](https://github.com/jbaker7989/VetManagementService/issues/93)

Staff with `auditRead` see visit history on each patient row. The first part of each entry currently shows the visit ID because visit records have no `date` field.

## Acceptance criteria

- **AC1.** Use `scheduledAt ?? checkedInAt ?? createdAt`, formatted with the locale date (for example `toLocaleDateString`), and fall back to the id only when there's no date.
- **AC2.** Browser test: a visit with `checkedInAt` shows its date.

The round plan also specifies using the visit ID if the selected timestamp is invalid. The entry retains its visit reason, status, and History action.
