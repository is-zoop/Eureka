import { createServer } from "node:net";

export async function selectLoopbackPort(preferredPorts = []) {
  for (const port of [...preferredPorts, 0]) {
    const server = createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
    } catch (error) {
      if (port && (error.code === "EADDRINUSE" || error.code === "EACCES")) continue;
      throw error;
    }
    const selected = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return selected;
  }
}
