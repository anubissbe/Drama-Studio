import { describe, expect, it } from 'vitest';

import {
  findJobSite,
  jobSiteRunsOn,
  promptSiteForJob,
} from '../../src/sites/job-sites';

describe('job sites', () => {
  it('runs Grok Imagine jobs on Grok only', () => {
    expect(jobSiteRunsOn('grok-imagine', 'grok')).toBe(true);
    expect(jobSiteRunsOn('grok-imagine', 'chatgpt')).toBe(false);
    expect(jobSiteRunsOn('unknown', 'grok')).toBe(false);
  });

  it('runs Higgsfield and InVideo jobs on their own prompt sites', () => {
    expect(jobSiteRunsOn('higgsfield', 'higgsfield')).toBe(true);
    expect(jobSiteRunsOn('higgsfield', 'invideo')).toBe(false);
    expect(jobSiteRunsOn('invideo', 'invideo')).toBe(true);
    expect(jobSiteRunsOn('invideo', 'pika')).toBe(false);
    for (const id of ['higgsfield', 'invideo']) {
      const site = promptSiteForJob(id);
      expect(site?.label, id).toBe(findJobSite(id)?.label);
      expect(site?.inputSelectors[0], id).toBe(
        findJobSite(id)?.inputSelectors[0],
      );
      expect(site?.inputSelectors.at(-1), id).toBe(
        'div[contenteditable="true"]',
      );
    }
  });

  it('tries the Imagine prompt box before the generic Grok ones', () => {
    const site = promptSiteForJob('grok-imagine');
    expect(site?.label).toBe('Grok Imagine');
    expect(site?.inputSelectors[0]).toBe(
      findJobSite('grok-imagine')?.inputSelectors[0],
    );
    expect(site?.inputSelectors).toContain('textarea');
  });
});
