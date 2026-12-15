// Tools the agent can call. They run in YOUR code, so they work the same
// with Claude or a self-hosted model. Add new tools to the `tools` array.
//
// Every tool's definition is sent with every model call, so keep descriptions
// short. (The current time is in the system prompt instead of a tool: that
// saves a whole extra model call whenever a date comes up.)
import type { ToolDefinition } from "./llm/types.ts";

export interface ToolContext {
  chatId: string;
  timezone: string;
}

export interface Tool {
  definition: ToolDefinition;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

// Empty for now. Next up: web_search, schedule_task.
export const tools: Tool[] = [];

export function toolDefinitions(): ToolDefinition[] {
  return tools.map((t) => t.definition);
}

export async function runTool(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<{ content: string; isError: boolean }> {
  const tool = tools.find((t) => t.definition.name === name);
  if (!tool) return { content: `Unknown tool "${name}"`, isError: true };
  try {
    return { content: await tool.run(input, ctx), isError: false };
  } catch (err) {
    return { content: err instanceof Error ? err.message : String(err), isError: true };
  }
}
