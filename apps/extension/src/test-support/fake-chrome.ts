/**
 * A small in-memory stand-in for the parts of `chrome.*` the service worker uses, for unit tests.
 * Behaves like Chrome where it matters here: dynamic rule ids must be unique, and an update removes first, then adds.
 */
export function makeChrome() {
  const storage = new Map<string, unknown>();
  const rules: Array<{ id: number }> = [];
  const updates: Array<{ removeRuleIds: number[]; addRules: Array<{ id: number }> }> = [];
  const alarms = new Map<string, { when?: number }>();
  const notifications: Array<{ id: string; title: string; message: string }> = [];
  const badge = { text: '' };
  return {
    storage,
    rules,
    updates,
    alarms,
    notifications,
    badge,
    api: {
      runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
      storage: {
        local: {
          get: async (name: string) => (storage.has(name) ? { [name]: storage.get(name) } : {}),
          set: async (values: Record<string, unknown>) => {
            for (const [name, value] of Object.entries(values)) storage.set(name, value);
          },
          remove: async (name: string) => void storage.delete(name),
        },
      },
      declarativeNetRequest: {
        RuleActionType: { REDIRECT: 'redirect' },
        ResourceType: { MAIN_FRAME: 'main_frame', SUB_FRAME: 'sub_frame' },
        getDynamicRules: async () => [...rules],
        updateDynamicRules: async ({ removeRuleIds = [], addRules = [] }: { removeRuleIds?: number[]; addRules?: Array<{ id: number }> }) => {
          updates.push({ removeRuleIds, addRules });
          // Like Chrome: removals first (unknown ids are ignored), then additions, which must have unique ids.
          for (const id of removeRuleIds) {
            const index = rules.findIndex((r) => r.id === id);
            if (index >= 0) rules.splice(index, 1);
          }
          for (const rule of addRules) {
            if (rules.some((r) => r.id === rule.id)) throw new Error(`Rule with id ${rule.id} does not have a unique ID.`);
            rules.push(rule);
          }
        },
      },
      alarms: {
        create: async (name: string, info: { when?: number }) => void alarms.set(name, info),
        clear: async (name: string) => alarms.delete(name),
      },
      action: {
        setBadgeText: async ({ text }: { text: string }) => void (badge.text = text),
        setBadgeBackgroundColor: async () => undefined,
        setBadgeTextColor: async () => undefined,
      },
      notifications: {
        create: async (id: string, options: { title: string; message: string }) => void notifications.push({ id, title: options.title, message: options.message }),
      },
    },
  };
}
