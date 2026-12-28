import { describe, expect, it } from 'vitest';
import { buildRefererRule } from './dnrRefererRule';

describe('buildRefererRule', () => {
  it('scopes the rule to the request domain instead of a substring filter', () => {
    const rule = buildRefererRule({
      ruleId: 20001,
      requestUrl: 'https://cdn.example.com/chapter/01.webp',
      pageUrl: 'https://reader.test/chapter/1',
    });

    expect(rule).not.toBeNull();
    expect(rule!.id).toBe(20001);
    expect(rule!.priority).toBe(2);
    expect(rule!.condition.requestDomains).toEqual(['cdn.example.com']);
    expect(rule!.condition.urlFilter).toBeUndefined();
    expect(rule!.condition.resourceTypes).toEqual(['xmlhttprequest', 'image', 'other']);
    expect(rule!.action.requestHeaders).toEqual([
      { header: 'Referer', operation: 'set', value: 'https://reader.test/chapter/1' },
    ]);
  });

  it('never matches a lookalike host embedded in a path or query string', () => {
    const rule = buildRefererRule({
      ruleId: 20002,
      requestUrl: 'https://cdn.example.com.attacker.test/cdn.example.com/01.webp',
      pageUrl: 'https://reader.test/chapter/1',
    });

    expect(rule!.condition.requestDomains).toEqual(['cdn.example.com.attacker.test']);
    expect(rule!.condition.urlFilter).toBeUndefined();
  });

  it('returns null for an unparseable URL instead of a catch-all rule', () => {
    expect(
      buildRefererRule({ ruleId: 20003, requestUrl: 'not a url', pageUrl: 'https://reader.test' })
    ).toBeNull();
  });

  it.each(['file:///tmp/a.png', 'data:image/png;base64,AAAA'])(
    'returns null for a URL without a hostname (%s)',
    (requestUrl) => {
      expect(
        buildRefererRule({ ruleId: 20004, requestUrl, pageUrl: 'https://reader.test' })
      ).toBeNull();
    }
  );

  it('preserves the page URL query and hash verbatim in the Referer header', () => {
    const rule = buildRefererRule({
      ruleId: 20005,
      requestUrl: 'https://cdn.example.com/01.webp',
      pageUrl: 'https://reader.test/chapter/1?page=2#top',
    });

    expect(rule!.action.requestHeaders).toEqual([
      { header: 'Referer', operation: 'set', value: 'https://reader.test/chapter/1?page=2#top' },
    ]);
  });
});
