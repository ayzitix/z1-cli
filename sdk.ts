/**
 * The one place z1-cli finds the z1 SDK.
 *
 * The CLI is a workspace tool, not a published package: it lives next to the
 * SDK instead of depending on it through node_modules. The old source imports
 * named an absolute home directory, which made the checkout unusable anywhere
 * else. This module resolves the checkout at runtime instead:
 *
 *   1. Z1_SDK_REPO
 *   2. a sibling ../z1-sdk (the `z1-projects/z1-sdk` + `z1-projects/z1-cli`
 *      layout)
 *   3. a z1-sdk directory under the current working directory
 *
 * The SDK must be installed and built (`pnpm install`, `pnpm -C z1 build`);
 * the CLI loads the built lib/ packages so it does not typecheck the SDK on
 * every start. If the checkout moves, set Z1_SDK_REPO or keep the two folders
 * siblings.
 */

import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { Runtime, RunHandle, Session, SessionStore, SessionSummary } from '@z1/bootstrap'
import type { ChatMessage } from '@z1/node'
import type { ApprovalService, RunEvent, RunResult, ToolService } from '@z1/runtime'

const here = dirname(fileURLToPath(import.meta.url))

const candidates = (): string[] => {
  const values = [
    process.env['Z1_SDK_REPO']?.trim(),
    resolve(here, '..', 'z1-sdk'),
    resolve(process.cwd(), 'z1-sdk'),
  ]
  return values.filter((value): value is string => value !== undefined && value !== '')
}

const resolveSdkRoot = (): string => {
  for (const candidate of candidates()) {
    const root = resolve(candidate)
    if (
      existsSync(join(root, 'z1', 'packages', 'bootstrap', 'lib', 'index.js')) &&
      existsSync(join(root, 'z1', 'packages', 'subagent', 'lib', 'index.js'))
    ) {
      return root
    }
  }
  const tried = candidates().map((candidate) => `  ${resolve(candidate)}`).join('\n')
  throw new Error(
    [
      'z1-sdk checkout not found or not built (bootstrap and subagent are required).',
      'Set Z1_SDK_REPO to the z1-sdk root and run:',
      '  pnpm install',
      '  pnpm -C z1 build',
      '',
      'Tried:',
      tried,
    ].join('\n'),
  )
}

export const SDK_ROOT = resolveSdkRoot()

/**
 * Point `tool.create` at a z2q checkout when the caller has not.
 *
 * `Z1_TOOL_SDK_PATH` is the engine's documented lever, but the two checkouts are
 * siblings in this layout, so the common case should not need an environment
 * variable. Only an unset variable is filled in: an explicit value — including a
 * deliberately wrong one — is the caller's decision and is never overwritten.
 */
const resolveToolSdkPath = (): string => {
  const explicit = process.env['Z1_TOOL_SDK_PATH']?.trim()
  if (explicit !== undefined && explicit !== '') return explicit
  const sibling = resolve(here, '..', 'z1-tool-sdk')
  for (const candidate of [sibling, resolve(process.cwd(), 'z1-tool-sdk')]) {
    if (existsSync(join(candidate, 'dist', 'index.js'))) {
      process.env['Z1_TOOL_SDK_PATH'] = candidate
      return candidate
    }
  }
  return ''
}

export const TOOL_SDK_ROOT = resolveToolSdkPath()

const load = async <T>(packageName: string): Promise<T> => {
  const file = join(SDK_ROOT, 'z1', 'packages', packageName, 'lib', 'index.js')
  return (await import(pathToFileURL(file).href)) as T
}

const bootstrap = await load<typeof import('@z1/bootstrap')>('bootstrap')
const agent = await load<typeof import('@z1/agent')>('agent')
const runtime = await load<typeof import('@z1/runtime')>('runtime')
const graph = await load<typeof import('@z1/graph')>('graph')
const subagent = await load<typeof import('@z1/subagent')>('subagent')
const node = await load<typeof import('@z1/node')>('node')
const nodeHost = await load<typeof import('@z1/node-host')>('node-host')
const mcp = await load<typeof import('@z1/mcp')>('mcp')
const installedTools = await load<typeof import('@z1/installed-tools')>('installed-tools')

export const { createRuntime, loadRuntimeConfig } = bootstrap
export const { buildAgentGraph } = agent
export const { runGraph } = runtime
export const {
  checkImageParts, isVisionModel, MAX_IMAGE_BYTES, MAX_IMAGES_PER_TURN, MAX_TURN_IMAGE_BYTES, visionRefusal,
} = node
export const { baseProcessEnv, readImageBytes, readImageFile } = nodeHost
export const { McpSession, mapToolResult } = mcp
export type { McpServerSpec } from '@z1/mcp'
export const { graphDigest } = graph
export const { SessionClearedError, SessionTooNewError, createSessionStore, findRepoRoot } = bootstrap
export const { resolveSessionRoot } = bootstrap
export const { createToolInstallSession } = bootstrap
export const { loadZ2q } = installedTools
export const { discoverSkills, emptySkillSurface, renderSkillResult } = bootstrap
export const {
  SUBAGENT_TOOL_NAME,
  SubagentError,
  SubagentGrantError,
  createSubagentTool,
  denyApprovalService,
  resolveToolGrant,
  restrictToolService,
  subagentBudgetFor,
  subagentToolSchema,
  withSubagentTool,
} = subagent

export type { Runtime, RunHandle, Session, SessionStore, SessionSummary, SkillRecord } from '@z1/bootstrap'
export type { ToolInstallSession } from '@z1/bootstrap'
export type { ChatMessage, ImagePart, Json, ModelHandle } from '@z1/node'
export type { ApprovalService, ArtifactService, RunEvent, RunResult, ToolService } from '@z1/runtime'
export type {
  SubagentBackgroundResult,
  SubagentCallGuard,
  SubagentErrorCode,
  SubagentGrantErrorCode,
  SubagentHost,
  SubagentInventory,
  SubagentLaunch,
  SubagentRunHandle,
  SubagentRunOverrides,
  SubagentTool,
  SubagentToolOptions,
  SubagentToolResult,
} from '@z1/subagent'
