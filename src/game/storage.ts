/**
 * What the game remembers on this device. A browser may refuse localStorage (cookies blocked,
 * private browsing, storage full): merely touching it then throws, which stopped the game from
 * starting. Through here it always works; refused, things are kept for this visit only.
 */
export interface Store {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function safeStore(real: () => Store): Store {
  /** What the browser refused to keep (null: removed here, but the browser may still hold it). */
  const memory = new Map<string, string | null>()
  return {
    getItem(key) {
      const kept = memory.get(key)
      if (kept !== undefined) return kept
      try {
        return real().getItem(key)
      } catch {
        return null
      }
    },
    setItem(key, value) {
      try {
        real().setItem(key, value)
        memory.delete(key)
      } catch {
        memory.set(key, value)
      }
    },
    removeItem(key) {
      try {
        real().removeItem(key)
        memory.delete(key)
      } catch {
        memory.set(key, null)
      }
    },
  }
}

export const store: Store = safeStore(() => localStorage)
