const DEFAULT_DESKTOP_PORT = 8080;

/** Desktop launchers pass the selected loopback port to their Next.js process. */
export function desktopLoopbackOrigin() {
  const value = process.env.EUREKA_DESKTOP_PORT;
  if (value === undefined) return `http://127.0.0.1:${DEFAULT_DESKTOP_PORT}`;
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) return null;
  return new URL(`http://127.0.0.1:${value}`).origin;
}
