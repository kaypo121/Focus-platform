/**
 * A small in-memory stand-in for the parts of `chrome.*` the service worker uses, for unit tests.
 * Behaves like Chrome where it matters here: dynamic rule ids must be unique, and an update removes first, then adds.
 */
type FakeTab = {
  id: number;
  url?: string;
  status?: string;
  windowId?: number;
  active?: boolean;
  hasContentScript?: boolean;
};

export function makeChrome() {
  const storage = new Map<string, unknown>();
  const rules: Array<{ id: number }> = [];
  const updates: Array<{ removeRuleIds: number[]; addRules: Array<{ id: number }> }> = [];
  const alarms = new Map<string, { when?: number }>();
  const notifications: Array<{ id: string; title: string; message: string }> = [];
  const badge = { text: '' };
  const tabs = new Map<number, FakeTab>();
  const tabUpdates: Array<{ tabId: number; props: Record<string, unknown> }> = [];
  const tabReloads: number[] = [];
  const tabMessages: Array<{ tabId: number; message: unknown }> = [];
  const removedTabs: number[] = [];
  let nextTabId = 1;

  const publicTab = (tab: FakeTab) => ({
    id: tab.id,
    url: tab.url,
    status: tab.status ?? 'complete',
    windowId: tab.windowId ?? 1,
    active: tab.active ?? false,
  });

  const matchesQuery = (url: string | undefined, patterns: string[] | string | undefined): boolean => {
    if (!patterns) return true;
    const list = Array.isArray(patterns) ? patterns : [patterns];
    return Boolean(url && list.some((pattern) => pattern === '<all_urls>' || pattern.startsWith('http') && url.startsWith('http')));
  };

  return {
    storage,
    rules,
    updates,
    alarms,
    notifications,
    badge,
    tabs,
    tabUpdates,
    tabReloads,
    tabMessages,
    removedTabs,
    addTab(tab: Partial<FakeTab> & { url: string }): number {
      const id = tab.id ?? nextTabId++;
      tabs.set(id, { status: 'complete', hasContentScript: true, ...tab, id });
      return id;
    },
    resetTabs(): void {
      tabs.clear();
      tabUpdates.length = 0;
      tabReloads.length = 0;
      tabMessages.length = 0;
      removedTabs.length = 0;
      nextTabId = 1;
    },
    api: {
      runtime: {
        id: 'test',
        getURL: (path: string) => `chrome-extension://test/${path}`,
      },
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
        get: async (name: string) => alarms.get(name),
        onAlarm: { addListener: () => undefined },
      },
      action: {
        setBadgeText: async ({ text }: { text: string }) => void (badge.text = text),
        setBadgeBackgroundColor: async () => undefined,
        setBadgeTextColor: async () => undefined,
      },
      notifications: {
        create: async (id: string, options: { title: string; message: string }) => void notifications.push({ id, title: options.title, message: options.message }),
      },
      tabs: {
        query: async ({ url }: { url?: string[] | string } = {}) =>
          [...tabs.values()].filter((tab) => matchesQuery(tab.url, url)).map(publicTab),
        get: async (tabId: number) => {
          const tab = tabs.get(tabId);
          if (!tab) throw new Error(`No tab with id: ${tabId}.`);
          return publicTab(tab);
        },
        update: async (tabId: number, props: Record<string, unknown>) => {
          const tab = tabs.get(tabId);
          if (!tab) throw new Error(`No tab with id: ${tabId}.`);
          tabUpdates.push({ tabId, props });
          if (typeof props.url === 'string') {
            tab.url = props.url;
            tab.status = 'complete';
          }
          return publicTab(tab);
        },
        reload: async (tabId: number) => {
          if (!tabs.has(tabId)) throw new Error(`No tab with id: ${tabId}.`);
          tabReloads.push(tabId);
        },
        sendMessage: async (tabId: number, message: unknown) => {
          tabMessages.push({ tabId, message });
          const tab = tabs.get(tabId);
          if (!tab) throw new Error(`No tab with id: ${tabId}.`);
          if (tab.hasContentScript === false) {
            throw new Error('Could not establish connection. Receiving end does not exist.');
          }
          return { ok: true };
        },
        remove: async (tabId: number) => {
          tabs.delete(tabId);
          removedTabs.push(tabId);
        },
        onRemoved: { addListener: () => undefined },
        onActivated: { addListener: () => undefined },
        onUpdated: { addListener: () => undefined },
      },
      webNavigation: {
        onBeforeNavigate: { addListener: () => undefined },
        onHistoryStateUpdated: { addListener: () => undefined },
      },
    },
  };
}
