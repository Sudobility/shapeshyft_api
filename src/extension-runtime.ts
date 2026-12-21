import { extensionSockets } from "./extension-sockets";
import { env } from "./lib/env-helper";

export const sockets = extensionSockets(env.get("SHAPESHYFT_EXTENSION_ID"));
