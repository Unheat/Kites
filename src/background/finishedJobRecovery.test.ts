import { describe, expect, it } from 'vitest';
import { respectsFinishedJob } from './finishedJobRecovery';

describe('respectsFinishedJob', () => {
  it('drops a stall report for a job the offscreen document already completed', () => {
    expect(
      respectsFinishedJob('PROCESS_JOB made no progress for 67s (stall limit 60s)', 'completed')
    ).toBe(true);
  });

  it('keeps a stall report when the job did not finish', () => {
    for (const status of ['processing', 'downloading', 'queued', 'error', undefined]) {
      expect(respectsFinishedJob('PROCESS_JOB made no progress for 67s (stall limit 60s)', status)).toBe(false);
    }
  });

  it('ignores unrelated failures even when the job looks completed', () => {
    // A stale completed row must not swallow a genuine pipeline error for the current attempt.
    expect(respectsFinishedJob('PROCESS_JOB failed: device lost', 'completed')).toBe(false);
  });

  it('matches the stall phrase case-insensitively', () => {
    expect(respectsFinishedJob('PROCESS_JOB Made No Progress for 67s', 'completed')).toBe(true);
  });

  it('rejects empty and non-stall messages', () => {
    expect(respectsFinishedJob('', 'completed')).toBe(false);
    expect(respectsFinishedJob('PROCESS_JOB reported no progress', 'completed')).toBe(false);
  });
});
