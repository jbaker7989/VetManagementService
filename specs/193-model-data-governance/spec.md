# SEC-03d Model-provider data governance

[GitHub issue #193](https://github.com/jbaker7989/VetManagementService/issues/193)

As a clinic owner, I want to know exactly what each agent sends to the model provider, and that it is not retained or used for training.

## Acceptance criteria

- **AC1.** A data inventory lists, per agent and context, every field sent to the provider; a test fails if any other field (for example owner contact, billing, staff identity) appears in a prompt or tool result.
- **AC2.** Provider settings for no training and minimum retention are documented and checked at startup where the provider exposes them.
- **AC3.** The clinic-facing privacy note states the provider, region and terms.
