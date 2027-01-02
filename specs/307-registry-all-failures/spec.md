# Agent registry startup diagnostics for #307

A startup with multiple malformed agent definitions stops after the first failure. Operators must restart after each repair to discover the next broken file. The HTTP and MCP processes should report the registry failures together and refuse startup.

## Acceptance criteria

- **AC1:** the diagnostic lists every failing file and reason, bounded and with no values, before exiting with code 1.
- **AC2:** a test with two malformed files gets both lines and exit 1.

[GitHub issue #307](https://github.com/jbaker7989/VetManagementService/issues/307)
