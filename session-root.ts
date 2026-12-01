import { resolveSessionRoot } from './sdk.ts'

/** Name the same location as the session store without creating it. */
export function probableSessionRoot(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return resolveSessionRoot({ cwd, env, readOnly: true }).root
}
