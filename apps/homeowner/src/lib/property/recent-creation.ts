/**
 * The ids of the properties this tab created (FIX-HO-002 D3, D9; shared kernel K1). In memory only,
 * never a storage area, a cookie or a URL; holds property ids and nothing else. The grant-wait
 * helper waits for access only for an id found here, so a foreign id is "not found" at once.
 */
export interface RecentCreationStore {
  add(propertyId: string): void;
  has(propertyId: string): boolean;
  remove(propertyId: string): void;
  clear(): void;
}

const MAX_IDS = 50;

export function createRecentCreationStore(): RecentCreationStore {
  const ids = new Set<string>();
  return Object.freeze({
    add(propertyId: string) {
      ids.delete(propertyId);
      ids.add(propertyId);
      while (ids.size > MAX_IDS) {
        const oldest = ids.values().next();
        if (oldest.done) break;
        ids.delete(oldest.value);
      }
    },
    has: (propertyId: string) => ids.has(propertyId),
    remove(propertyId: string) {
      ids.delete(propertyId);
    },
    clear() {
      ids.clear();
    },
  });
}
