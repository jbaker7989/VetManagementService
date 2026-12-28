import { hiddenFault } from "./hidden-error-fixture.js";

export * from "../../lib/integrationProposals.js";

export async function awaitIntegrationProposal() {
  throw hiddenFault("MCP proposal transport");
}
