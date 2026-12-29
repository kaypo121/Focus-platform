import type { SessionPolicy } from '@focusguard/policy-schema';

/**
 * Declarative Net Request rule management.
 *
 * Manual domain and category restrictions are compiled into DNR dynamic rules
 * that redirect matching navigations to the block page. This is the strongest
 * deterministic enforcement available in MV3: it runs in the browser's network
 * stack, before the page loads, and cannot be bypassed by page script.
 *
 * The rule budget is respected: Chrome caps dynamic rules at 5000, and the
 * category lists are curated to stay far below that (see packages/contracts
 * categories.ts). We still guard by chunking and counting.
 */

const BLOCK_PAGE = chrome.runtime.getURL('block/block.html');
const RULE_ID_BASE = 1;
export const MAX_DNR_RULES = 5000;
const BLOCKED_RESOURCE_TYPES = [
  chrome.declarativeNetRequest.ResourceType.MAIN_FRAME,
  // Match navigations inside iframes too, so an allowed page cannot embed a
  // manually blocked site in a frame to bypass the network rule.
  chrome.declarativeNetRequest.ResourceType.SUB_FRAME,
];

export type RuleSet = {
  /** All dynamic rules currently installed by FocusGuard. */
  rules: chrome.declarativeNetRequest.Rule[];
  count: number;
};

function blockPageUrl(reason: string): string {
  return `${BLOCK_PAGE}?reason=${encodeURIComponent(reason)}`;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Rule condition for one blocked domain pattern.
 *
 * `domain.com` matches the apex and all subdomains (`||domain.com`).
 * `*.domain.com` must match subdomains only, like the policy engine's
 * domainMatches: an anchored RE2 regex is used so the apex is not over-blocked.
 */
function conditionForDomain(domain: string): chrome.declarativeNetRequest.RuleCondition {
  if (domain.startsWith('*.')) {
    const apex = domain.slice(2);
    return {
      regexFilter: `^https?://([^/]+\\.)+${escapeRegex(apex)}(:\\d+)?([/?#]|$)`,
      resourceTypes: BLOCKED_RESOURCE_TYPES,
    };
  }
  return {
    // The trailing `^` anchors the host boundary so `example.com` cannot match
    // `example.com.evil.test` while still covering subdomains and ports.
    urlFilter: `||${domain}^`,
    resourceTypes: BLOCKED_RESOURCE_TYPES,
  };
}

/** Number of DNR rules the policy asks for before the browser cap is applied. */
export function requestedRuleCount(policy: SessionPolicy): number {
  return policy.manualRules.reduce((total, manual) => total + manual.domains.length, 0);
}

/**
 * Builds the DNR rules for a policy. Each manual rule expands to one DNR rule
 * per domain using `urlFilter` with a leading `||` anchor so that
 * `instagram.com` matches subdomains but not `notinstagram.com`.
 */
export function buildRulesForPolicy(policy: SessionPolicy): chrome.declarativeNetRequest.Rule[] {
  const rules: chrome.declarativeNetRequest.Rule[] = [];
  let id = RULE_ID_BASE;

  for (const manual of policy.manualRules) {
    for (const domain of manual.domains) {
      if (rules.length >= MAX_DNR_RULES) break;
      rules.push({
        id: id++,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.REDIRECT,
          redirect: { url: blockPageUrl('manual_block') },
        },
        condition: conditionForDomain(domain),
      });
    }
  }
  return rules;
}

/** True when the installed rules cover the whole policy without truncation. */
export function rulesCoverPolicy(policy: SessionPolicy, rulesInstalled: number): { ok: boolean; reason?: string } {
  const requested = requestedRuleCount(policy);
  if (requested === 0) return { ok: true };
  if (rulesInstalled === 0) return { ok: false, reason: 'rules_missing' };
  const expected = Math.min(requested, MAX_DNR_RULES);
  if (requested > MAX_DNR_RULES || rulesInstalled < expected) {
    return { ok: false, reason: 'rules_truncated' };
  }
  return { ok: true };
}

/** Removes every dynamic rule FocusGuard previously installed. */
export async function clearAllRules(): Promise<void> {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  if (existing.length === 0) return;
  const ids = existing.map((rule) => rule.id);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: ids });
}

/**
 * Installs the policy's rules, replacing any previous set, and returns the count.
 *
 * The swap is one atomic update, never clear-then-add: the content script reaches
 * this on page loads, and a gap with no rules would let a blocked site through.
 * Ids that are about to be added are removed too, so two overlapping calls cannot
 * collide on a duplicate id. When the installed rules already match, nothing is touched.
 */
export async function installRules(policy: SessionPolicy): Promise<number> {
  const wanted = buildRulesForPolicy(policy);
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  if (sameRules(existing, wanted)) return wanted.length;
  const removeRuleIds = [...new Set([...existing.map((rule) => rule.id), ...wanted.map((rule) => rule.id)])];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules: wanted });
  return wanted.length;
}

function sameRules(a: chrome.declarativeNetRequest.Rule[], b: chrome.declarativeNetRequest.Rule[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((rule) => [rule.id, JSON.stringify(rule)]));
  return b.every((rule) => byId.get(rule.id) === JSON.stringify(rule));
}

/** Returns the number of dynamic rules currently installed. */
export async function installedRuleCount(): Promise<number> {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  return rules.length;
}

/** Returns the ids of the dynamic rules currently installed. */
export async function installedRuleIds(): Promise<number[]> {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  return rules.map((rule) => rule.id);
}
