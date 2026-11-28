import type { CatalogCommand } from "../../../server/agent/command-catalog";

type Command = Pick<CatalogCommand, "name" | "description" | "source" | "organizationCapability">;
export const REMOTE_COMMAND_NAME = /^(?:skill:)?[a-zA-Z0-9_.-]{1,96}$/;

export function remoteCommandOptions(commands: Command[]) {
  const extensions = new Set(commands.filter(command => command.source === "extension").map(command => command.name));
  return commands.filter(command => command.source !== "extension" && !command.organizationCapability
    && REMOTE_COMMAND_NAME.test(command.name) && !extensions.has(command.name));
}
