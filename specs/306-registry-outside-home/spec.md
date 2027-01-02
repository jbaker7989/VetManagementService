# #306 Agent registry definition confinement

[GitHub issue #306](https://github.com/jbaker7989/VetManagementService/issues/306)

The agent registry follows a symlinked definition file and an `agents/` parent that resolves outside `agent-home`. A direct symlink at `agents/<id>` is refused as `unexpected_entry` on the plan base. Both escaping path shapes need the same reviewed startup diagnostic.

## Acceptance criteria

- **AC1:** a definition file or agent directory whose real path is outside `agent-home` is refused with reason `outside_home`, through the #279 diagnostic.
- **AC2:** unit and integration tests with a symlinked `agent.json` and a symlinked directory.

An operator can continue using definition file and directory links that resolve inside the canonical home. A dangling link or link cycle is reported as `unreadable`. The startup diagnostic names the relative definition file and exits with code 1.
