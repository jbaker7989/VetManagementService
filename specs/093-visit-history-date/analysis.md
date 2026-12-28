# Analyze #93

- **Coverage.** Unit tests pin precedence and fallbacks. Integration covers HTTP fields used by the label. Chrome covers the visible patient-row labels for staff with `auditRead`.
- **Scope.** A shared history utility and one patient-row expression cover the behavior. The existing history module already loads in the app and browser fixtures.
- **Consistency.** The issue and round plan agree on selection and date formatting. The plan resolves invalid timestamps by using the ID.
