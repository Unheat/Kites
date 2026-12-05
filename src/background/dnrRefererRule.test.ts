import { describe, expect, it } from 'vitest';
import { buildRefererRule } from './dnrRefererRule';

describe('buildRefererRule', () => {
  it('scopes the header rule to the request host instead of a substring URL filter', () => {
    const rule = buildRefererRule({
      ruleId: 20_001,
      requestUrl: 'https://cdn.example.com/pages/001.jpg?token=abc',
      pageUrl: 'https://reader.test/chapter/1',
    });

    expect(rule).not.toBeNull();
    expect(rule?.condition.requestDomains).toEqual(['cdn.example.com']);
    expect(rule?.condition.urlFilter).toBeUndefined();
    expect(rule?.action.requestHeaders?.[0]).toEqual({
      header: 'Referer',
      operation: 'set',
      value: 'https://reader.test/chapter/1',
    });
  });

  it('keeps IP hosts exact so lookalike origins cannot receive the page referer', () => {
    const rule = buildRefererRule({
      ruleId: 20_002,
      requestUrl: 'http://127.0.0.1:8080/page.png',
      pageUrl: 'https://reader.test/chapter/1',
    });

    expect(rule?.condition.requestDomains).toEqual(['127.0.0.1']);
  });

  it('returns null for an unparseable request URL instead of a catch-all rule', () => {
    expect(
      buildRefererRule({ ruleId: 20_003, requestUrl: 'not a url', pageUrl: 'https://reader.test' })
    ).toBeNull();
  });
});
