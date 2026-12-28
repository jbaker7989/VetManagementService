// Pi's file settings storage takes a lock beside settings.json on every read (proper-lockfile creates settings.json.lock),
// so each session wrote into the repository's agent-home (round 19 validation F1, #144). The reviewed settings file is
// read here and handed to Pi as an in-memory manager: sessions get the same settings, and nothing a session changes is
// written back. assertSafeAgentSettings (lib/startupChecks.js) still validates the same file at startup.
import { readFileSync } from "node:fs";
import path from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

export function agentSettingsManager(agentDir) {
  const settings = JSON.parse(readFileSync(path.join(agentDir, "settings.json"), "utf8"));
  return SettingsManager.inMemory(settings);
}
