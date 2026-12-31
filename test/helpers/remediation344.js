import { APPROVALS } from "./remediation341.js";

// Inject faults on one authority only. Independent readers continue to use the real database.
export function faultPublication(authority, atFault) {
  const write = authority.write.bind(authority);
  authority.write = async (work, hooks) => {
    let publication = false;
    const result = await write((tx) => work(new Proxy(tx, {
      get(target, key) {
        const method = target[key];
        if (typeof method !== "function") return method;
        return async (...args) => {
          const draft = key === "putState" && args[0] === APPROVALS && args[1].data.trigger;
          const event = key === "insertEvent" && args[0].action;
          if (draft) {
            publication = true;
            await atFault("before insert");
          }
          const value = await method.apply(target, args);
          if (draft) await atFault("after insert");
          if (event === "workflow.proposal") await atFault("after event");
          if (event === "workflow.proposal_terminal") await atFault("after terminal");
          return value;
        };
      },
    })), hooks);
    if (publication) await atFault("after commit");
    return result;
  };
  return () => { authority.write = write; };
}
