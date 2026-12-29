import { describe, expect, it } from 'vitest';
import { STORAGE_KEYS } from './constants';

describe('Centralized STORAGE_KEYS', () => {
  it('locks the canonical chrome.storage.local key values', () => {
    expect(STORAGE_KEYS).toEqual({
      POPUP_STATE: 'popupState',
      AUTH_TOKEN: 'kites_oauth_auth_token',
      AUTH_EXPIRES_AT: 'kites_oauth_token_expires_at',
      WEBGPU_SUPPORTED: 'hardware_webgpu_supported',
      ACTIVE_COLOR_ID: 'activeColorId',
      CUSTOM_API_DRAFT: 'customApiDraft',
      READER_PROGRESS: 'kites_reader_progress',
      DEBUG_PIPELINE_AUDIT: 'kites_debug_pipeline_audit',
    });
  });
});
