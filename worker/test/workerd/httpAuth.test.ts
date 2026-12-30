import { describe, expect, it } from 'vitest';
import {
  EXTENSION_CHAT_REQUEST,
  clientIp,
  createWorkerHarness,
  dispatchHttp,
  readJsonBody,
} from './harness';
import type { ErrorResponseBody } from './harness';

const QUOTA_PATH = '/v1/quota';
const COMPLETIONS_PATH = '/v1/chat/completions';
const MISSING_TOKEN_CODE = 'missing_token';
const INVALID_TOKEN_CODE = 'invalid_token';
const AUTH_ERROR_TYPE = 'authentication_error';
const MALFORMED_AUTHORIZATION = 'Bearer not-a-jwt';

describe('Worker HTTP auth guard in workerd', () => {
  it('returns 401 when the Authorization header is missing on quota and completions', async () => {
    const mf = await createWorkerHarness();
    try {
      const quotaResponse = await dispatchHttp(mf, QUOTA_PATH, {
        method: 'GET',
        clientIp: clientIp(1),
      });
      expect(quotaResponse.status).toBe(401);
      expect(quotaResponse.headers.get('content-type')).toBe('application/json');
      const quotaBody = await readJsonBody<ErrorResponseBody>(quotaResponse);
      expect(quotaBody.error.code).toBe(MISSING_TOKEN_CODE);
      expect(quotaBody.error.type).toBe(AUTH_ERROR_TYPE);

      const completionsResponse = await dispatchHttp(mf, COMPLETIONS_PATH, {
        method: 'POST',
        clientIp: clientIp(2),
        headers: { 'Content-Type': 'application/json' },
        body: EXTENSION_CHAT_REQUEST,
      });
      expect(completionsResponse.status).toBe(401);
      const completionsBody = await readJsonBody<ErrorResponseBody>(completionsResponse);
      expect(completionsBody.error.code).toBe(MISSING_TOKEN_CODE);
      expect(completionsBody.error.type).toBe(AUTH_ERROR_TYPE);
    } finally {
      await mf.dispose();
    }
  });

  it('returns 401 when the bearer token is malformed on quota and completions', async () => {
    const mf = await createWorkerHarness();
    try {
      const quotaResponse = await dispatchHttp(mf, QUOTA_PATH, {
        method: 'GET',
        clientIp: clientIp(3),
        headers: { Authorization: MALFORMED_AUTHORIZATION },
      });
      expect(quotaResponse.status).toBe(401);
      const quotaBody = await readJsonBody<ErrorResponseBody>(quotaResponse);
      expect(quotaBody.error.code).toBe(INVALID_TOKEN_CODE);
      expect(quotaBody.error.type).toBe(AUTH_ERROR_TYPE);

      const completionsResponse = await dispatchHttp(mf, COMPLETIONS_PATH, {
        method: 'POST',
        clientIp: clientIp(4),
        headers: {
          'Content-Type': 'application/json',
          Authorization: MALFORMED_AUTHORIZATION,
        },
        body: EXTENSION_CHAT_REQUEST,
      });
      expect(completionsResponse.status).toBe(401);
      const completionsBody = await readJsonBody<ErrorResponseBody>(completionsResponse);
      expect(completionsBody.error.code).toBe(INVALID_TOKEN_CODE);
      expect(completionsBody.error.type).toBe(AUTH_ERROR_TYPE);
    } finally {
      await mf.dispose();
    }
  });
});
