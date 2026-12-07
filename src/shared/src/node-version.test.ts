import { describe, it, expect } from 'vitest';
import {
  SUPPORTED_NODE_MAJORS,
  parseNodeMajor,
  isSupportedNodeVersion,
  unsupportedNodeMessage,
} from './node-version.js';

describe('parseNodeMajor', () => {
  it('parses plain and v-prefixed versions', () => {
    expect(parseNodeMajor('22.22.1')).toBe(22);
    expect(parseNodeMajor('v24.18.0')).toBe(24);
    expect(parseNodeMajor('26.14.0')).toBe(26);
  });

  it('returns null for garbage', () => {
    expect(parseNodeMajor('not-a-version')).toBeNull();
    expect(parseNodeMajor('')).toBeNull();
    expect(parseNodeMajor('22')).toBeNull();
  });
});

describe('isSupportedNodeVersion', () => {
  it('accepts every supported LTS major', () => {
    for (const major of SUPPORTED_NODE_MAJORS) {
      expect(isSupportedNodeVersion(`${major}.0.0`)).toBe(true);
    }
  });

  it('rejects end-of-life lines (20, 25)', () => {
    expect(isSupportedNodeVersion('20.19.3')).toBe(false);
    expect(isSupportedNodeVersion('25.9.0')).toBe(false);
  });

  it('rejects old and untested-future majors', () => {
    expect(isSupportedNodeVersion('18.20.8')).toBe(false);
    expect(isSupportedNodeVersion('27.0.0')).toBe(false);
  });
});

describe('unsupportedNodeMessage', () => {
  it('names the component, current version and the fix', () => {
    const msg = unsupportedNodeMessage('cg', '20.19.3');
    expect(msg).toContain('cg');
    expect(msg).toContain('20.19.3');
    expect(msg).toContain('nvm install 26');
  });
});
