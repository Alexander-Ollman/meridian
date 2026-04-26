import type { Transform, RequestContext } from "../transform"
import { extractFileChangesFromBash, type FileChange } from "../fileChanges"
import { BLOCKED_BUILTIN_TOOLS, CLAUDE_CODE_ONLY_TOOLS, ALLOWED_MCP_TOOLS } from "../tools"
import { buildAgentDefinitions } from "../agentDefs"
import { fuzzyMatchAgentName } from "../agentMatch"

export const openCodeTransforms: Transform[] = [
  {
    name: "opencode-core",
    adapters: ["opencode"],

    onRequest(ctx: RequestContext): RequestContext {
      const body = ctx.body

      // Tool configuration
      const blockedTools = BLOCKED_BUILTIN_TOOLS
      const incompatibleTools = CLAUDE_CODE_ONLY_TOOLS
      const allowedMcpTools = ALLOWED_MCP_TOOLS
      const coreToolNames: readonly string[] = ["read", "write", "edit", "bash", "glob", "grep"]

      // Passthrough mode (env var, default true)
      const envVal = process.env.MERIDIAN_PASSTHROUGH ?? process.env.CLAUDE_PROXY_PASSTHROUGH
      const passthrough = !(envVal === "0" || envVal === "false" || envVal === "no")

      // SDK agents (parse Task tool description)
      let sdkAgents: Record<string, any> = {}
      if (Array.isArray(body.tools)) {
        const taskTool = body.tools.find((t: any) => t.name === "task" || t.name === "Task")
        if (taskTool?.description) {
          sdkAgents = buildAgentDefinitions(taskTool.description, [...allowedMcpTools])
        }
      }

      // SDK hooks (fuzzy-match agent names in Task tool)
      let sdkHooks: any = undefined
      const validAgentNames = Object.keys(sdkAgents)
      if (validAgentNames.length > 0) {
        sdkHooks = {
          PreToolUse: [{
            matcher: "Task",
            hooks: [async (input: any) => ({
              hookSpecificOutput: {
                hookEventName: "PreToolUse" as const,
                updatedInput: {
                  ...input.tool_input,
                  subagent_type: fuzzyMatchAgentName(
                    String(input.tool_input?.subagent_type || ""),
                    validAgentNames
                  ),
                },
              },
            })],
          }],
        }
      }

      // System context addendum (agent name hints)
      let systemContext = ctx.systemContext
      if (validAgentNames.length > 0 && systemContext !== undefined) {
        systemContext += `\n\nIMPORTANT: When using the task/Task tool, the subagent_type parameter must be one of these exact values (case-sensitive, lowercase): ${validAgentNames.join(", ")}. Do NOT capitalize or modify these names.`
      } else if (validAgentNames.length > 0) {
        systemContext = `IMPORTANT: When using the task/Task tool, the subagent_type parameter must be one of these exact values (case-sensitive, lowercase): ${validAgentNames.join(", ")}. Do NOT capitalize or modify these names.`
      }

      // Host application system context addendum (e.g., era-code proxy instructions).
      // Only inject when tools are present — utility requests (title generation,
      // category dispatch) have no tools and the addendum about agent routing
      // is irrelevant noise that corrupts their lightweight prompts.
      const hostAddendum = process.env.MERIDIAN_SYSTEM_ADDENDUM
      if (hostAddendum && Array.isArray(body.tools) && body.tools.length > 0) {
        systemContext = (systemContext ?? '') + '\n\n' + hostAddendum
      }

      // File change extraction function
      const extractFileChangesFromToolUse = (toolName: string, toolInput: unknown): FileChange[] => {
        const input = toolInput as Record<string, unknown> | null | undefined
        const filePath = input?.filePath ?? input?.file_path ?? input?.path
        const lowerName = toolName.toLowerCase()
        if (lowerName === "write" && filePath) {
          return [{ operation: "wrote", path: String(filePath) }]
        }
        if ((lowerName === "edit" || lowerName === "multiedit") && filePath) {
          return [{ operation: "edited", path: String(filePath) }]
        }
        if (lowerName === "bash" && input?.command) {
          return extractFileChangesFromBash(String(input.command))
        }
        return []
      }

      return {
        ...ctx,
        blockedTools,
        incompatibleTools,
        allowedMcpTools,
        coreToolNames,
        passthrough,
        sdkAgents,
        sdkHooks,
        systemContext,
        supportsThinking: true,
        shouldTrackFileChanges: false,
        extractFileChangesFromToolUse,
      }
    },
  },
]
