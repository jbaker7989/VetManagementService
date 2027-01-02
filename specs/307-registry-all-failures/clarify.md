# Clarify #307

- Report the first failing check for each file, in the existing sorted directory order. That gives the operator one repair per file and preserves the existing precedence within each file.
- Show the first 20 failing files. When the count exceeds 20, append `Agent registry: and N more` using the exact omitted count.
- Check cross-file references only after all definitions pass their individual checks. A missing or invalid definition can otherwise cause secondary callee errors. During cross-file validation, report the first failure per file and keep duplicate tool contexts ahead of unknown callees.
- Keep the existing terminal diagnostics for an unreadable or empty `agents/` directory. A stray entry is a file-level failure and can appear alongside a malformed definition.
- Keep #279's diagnostic wording and sanitization and #306's path checks. The clinical and Rx behaviour digest input lists both exclude the registry module.
