export const REPLAY_HEADER = /^(?:accept|content-type|referer|x-requested-with|user-agent)$/i;
const SENSITIVE_HEADER = /auth|cookie|token|secret|credential|signature|session|csrf|xsrf|(?:^|-)(?:key|sign|password)(?:$|-)/i;
const BUSINESS_HEADER = /^x-(?:business|query|tenant|shop|store|region|locale|site)(?:-[a-z0-9]+)*$/i;
const HEADER_NAME = /^[a-z][a-z0-9-]{0,79}$/;

export function recordingHeaders(input: unknown) {
  if (!Array.isArray(input)) return [];
  const entries = new Map<string, string | null>();
  for (const pair of input.slice(0, 64)) {
    if (!Array.isArray(pair) || typeof pair[0] !== "string") continue;
    const name = pair[0].toLowerCase();
    if (!HEADER_NAME.test(name)) continue;
    const value = pair[1];
    entries.set(name, !SENSITIVE_HEADER.test(name) && (REPLAY_HEADER.test(name) || BUSINESS_HEADER.test(name) || name === "origin")
      && typeof value === "string" && value.length <= 1024 && !/[\r\n\x00]|bearer\s|^eyJ|(?:[?&]|^)(?:token|sign|password|key|code)=/i.test(value) ? value : null);
  }
  return [...entries];
}
