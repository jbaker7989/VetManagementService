// #185 HA-09 (plan K3): what every caller of the provider pool (K1, #214) needs to recognise an all-down outage.
// The pool throws ProviderUnavailableError (code PROVIDER_UNAVAILABLE, expose: true) when no model can serve. Callers
// match on the code, so this module works with #214's real error class and with the test stub alike.
export const PROVIDER_UNAVAILABLE = "PROVIDER_UNAVAILABLE";
export const PROVIDER_UNAVAILABLE_MESSAGE = "The assistant is unavailable right now; nothing was sent to a model.";

export const isProviderUnavailable = (error) => error !== null && typeof error === "object" && error.code === PROVIDER_UNAVAILABLE;
