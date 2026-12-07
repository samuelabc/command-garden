// Supported Node.js release lines.
//
// commandGarden is tested in CI on Node 22, 24 and 26 (all LTS lines as of
// late 2026). Node 20 and 25 are end-of-life and must not be used: they no
// longer receive security fixes. Anything else (older, odd-numbered, or
// newer-than-tested majors) is refused at startup with an actionable
// message instead of failing later with a cryptic error.
export const SUPPORTED_NODE_MAJORS: readonly number[] = [22, 24, 26];

export function parseNodeMajor(version: string): number | null {
  const match = /^v?(\d+)\./.exec(version.trim());
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isNaN(major) ? null : major;
}

export function isSupportedNodeVersion(version: string): boolean {
  const major = parseNodeMajor(version);
  return major !== null && SUPPORTED_NODE_MAJORS.includes(major);
}

export function unsupportedNodeMessage(component: string, version: string): string {
  return [
    `${component}: unsupported Node.js version v${version.replace(/^v/, '')}.`,
    `commandGarden requires Node.js ${SUPPORTED_NODE_MAJORS.join(', ')} (LTS) — older lines are end-of-life and newer ones are untested.`,
    'Switch with: nvm install 26 && nvm use 26  (or download Node 26 LTS from https://nodejs.org)',
  ].join('\n');
}

/**
 * Fail fast if the current runtime is not a supported Node.js LTS line.
 * Call this at the very top of every long-running entry point (CLI, daemon,
 * app server) so users get a clear refusal instead of a downstream crash.
 */
export function assertSupportedNode(component: string, version: string = process.versions.node): void {
  if (!isSupportedNodeVersion(version)) {
    console.error(unsupportedNodeMessage(component, version));
    process.exit(1);
  }
}
