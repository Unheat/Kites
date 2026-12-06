/**
 * Builds the temporary declarativeNetRequest rule used to fetch anti-hotlinking CDN images
 * with the reader's page as Referer.
 *
 * The rule must never use a substring `urlFilter` for this: a hostname filter also matches
 * lookalike origins and hostnames embedded in paths or query strings, which would leak the
 * page URL as a Referer to unrelated requests while the rule is active. `requestDomains`
 * matches the request's own domain (and its subdomains) only.
 */

/** DNR priority for the temporary referer rule (same as the previous inline rule). */
const REFERER_RULE_PRIORITY = 2;

/** Request types that may carry the anti-hotlinking image fetch. */
const REFERER_RULE_RESOURCE_TYPES: chrome.declarativeNetRequest.ResourceType[] = [
  'xmlhttprequest' as chrome.declarativeNetRequest.ResourceType,
  'image' as chrome.declarativeNetRequest.ResourceType,
  'other' as chrome.declarativeNetRequest.ResourceType,
];

/** Inputs for one temporary referer rule. */
export interface RefererRuleInput {
  ruleId: number;
  requestUrl: string;
  pageUrl: string;
}

/**
 * Builds a session rule that sets the Referer header for one image host.
 *
 * @param input - Rule ID, image URL being fetched, and the reader page URL.
 * @returns A DNR rule scoped to the image host, or null when the URL has no parseable host.
 */
export function buildRefererRule({
  ruleId,
  requestUrl,
  pageUrl,
}: RefererRuleInput): chrome.declarativeNetRequest.Rule | null {
  let hostname = '';
  try {
    hostname = new URL(requestUrl).hostname;
  } catch {
    return null;
  }
  if (!hostname) return null;

  return {
    id: ruleId,
    priority: REFERER_RULE_PRIORITY,
    action: {
      type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
      requestHeaders: [
        {
          header: 'Referer',
          operation: 'set' as chrome.declarativeNetRequest.HeaderOperation,
          value: pageUrl,
        },
      ],
    },
    condition: {
      requestDomains: [hostname],
      resourceTypes: REFERER_RULE_RESOURCE_TYPES,
    },
  };
}
