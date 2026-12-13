import { describe, expect, it } from 'vitest';

import { t, type MessageKey } from '../../src/sidepanel/i18n';
import { AI_SITES } from '../../src/sites/ai-sites';

const KEYS: MessageKey[] = [
  'description',
  'sites',
  'sitesTitle',
  'sitesIntro',
  'sitesNote',
  'control',
  'settings',
  'debug',
  'openGrok',
  'notOnGrok',
  'pageChecked',
  'siteChanged',
  'tipTitle',
];

describe('side-panel copy', () => {
  it('has a non-empty English string for every key', () => {
    for (const key of KEYS) expect(t(key).trim()).not.toBe('');
  });

  it('carries none of the old product names', () => {
    const copy = KEYS.map(t).join('\n');
    expect(copy).not.toMatch(/paks|grok automator|sellify|chris\.dev/i);
  });

  it('counts the same number of sites as the Sites tab lists', () => {
    expect(t('description')).toContain(`${AI_SITES.length} AI sites`);
  });
});
