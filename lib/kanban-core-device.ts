import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function resolveKanbanCoreDeviceId(
  override?: string,
): Promise<{ ok: true; deviceId: string } | { ok: false; error: string }> {
  if (override !== undefined) {
    const deviceId = override.trim();
    if (!deviceId) return { ok: false, error: "kanban-core deviceId is blank." };
    return { ok: true, deviceId };
  }
  try {
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(agentDir, agentDir);
    const deviceId = settingsManager.getOrCreateDeviceId().trim();
    await settingsManager.flush();
    if (!deviceId) return { ok: false, error: "The pi install device id is blank." };
    return { ok: true, deviceId };
  } catch (error) {
    return { ok: false, error: `Could not read the pi install device id: ${errorMessage(error)}` };
  }
}
