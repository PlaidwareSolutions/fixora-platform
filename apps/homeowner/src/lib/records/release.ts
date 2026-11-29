import type { ClientSettings } from '../settings';

/**
 * The release refusal of the interim record wording (FIX-HO-016 plan D-2; FD-13 statement 4;
 * OD-W7-13 option A; founder round 16: "a release composition still refuses interim wording"). The
 * maintenance and warranty screens carry interim wording only, so a production build shows none of
 * them: no section, no link, no record read. Development and Staging (the test environments and the
 * internal alpha) show them under the interim label. The client form of the server's
 * `interimAgreementVersion` (null in production). Counsel's wording lifts this gate in the same
 * change that replaces `words.ts` (hand-off H-1).
 */
export function recordScreensShown(appEnv: ClientSettings['appEnv']): boolean {
  return appEnv === 'development' || appEnv === 'staging';
}
