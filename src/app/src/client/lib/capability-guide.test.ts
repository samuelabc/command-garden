import { describe, it, expect } from 'vitest';
import { CAPABILITIES, CAPABILITY_RISK, HIGH_RISK_CAPABILITIES } from '@commandgarden/shared/capabilities';
import { CAPABILITY_GUIDE, capabilityRows } from './capability-guide.js';

describe('CAPABILITY_GUIDE (Concepts page drift guard)', () => {
  it('documents every capability the shared package defines, and nothing else', () => {
    expect(Object.keys(CAPABILITY_GUIDE).sort()).toEqual([...CAPABILITIES].sort());
  });

  it('gives every capability a zone and a non-empty description', () => {
    for (const cap of CAPABILITIES) {
      expect(CAPABILITY_GUIDE[cap].runsIn.length).toBeGreaterThan(0);
      expect(CAPABILITY_GUIDE[cap].description.length).toBeGreaterThan(20);
    }
  });

  it('renders one row per capability, in shared order', () => {
    const rows = capabilityRows();
    expect(rows.map((r) => r.cap)).toEqual([...CAPABILITIES]);
  });

  it('uses the shared risk tier for every row, never a hand-copied one', () => {
    for (const row of capabilityRows()) {
      expect(row.risk).toBe(CAPABILITY_RISK[row.cap]);
    }
  });

  it('covers exactly the four high-risk capabilities as high', () => {
    const high = capabilityRows().filter((r) => r.risk === 'high').map((r) => r.cap);
    expect(high.sort()).toEqual([...HIGH_RISK_CAPABILITIES].sort());
    expect(high).toHaveLength(4);
  });
});
