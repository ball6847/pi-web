import { isMcpEntryRefusal, validateMcpProject } from "./mcp-entry-request";
import type { KanbanFailure, KanbanFailureCode } from "./kanban-types";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function validateKanbanCwd(value: unknown): Promise<{ ok: true; cwd: string } | KanbanFailure> {
  try {
    const result = await validateMcpProject(value);
    if (isMcpEntryRefusal(result)) {
      return { ok: false, code: result.body.reason as KanbanFailureCode, error: result.body.error };
    }
    return { ok: true, cwd: result.cwd };
  } catch (error) {
    return { ok: false, code: "internal", error: errorMessage(error) };
  }
}
