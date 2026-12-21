import type { ContextUse, LoadedModel } from "./api";

/**
 * How full the context is, from the newest turn only: null when that reply was stopped or failed, and
 * when another model or context size is loaded now, since the figures would not be true of it.
 */
export function currentUse(turns: { use?: ContextUse }[], loaded: LoadedModel | null): ContextUse | null {
  const use = turns.at(-1)?.use;
  if (!use || !loaded || use.model !== loaded.id || use.ctx !== loaded.ctx) return null;
  return use.tokens != null || use.dropped > 0 ? use : null;
}
