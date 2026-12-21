/**
 * @fileoverview ShapeShyft API entry point
 * @description The server itself -- middleware, health checks, Bun options --
 * comes from @sudobility/shapeshyft_service; this names the product and hands
 * it ShapeShyft's routes and database.
 */

import { createApiServer } from "@sudobility/shapeshyft_service";
import { db, initDatabase } from "./db";
import { routes } from "./service";
import { sockets } from "./extension-runtime";
import { env } from "./lib/env-helper";

const server = createApiServer({
  name: "ShapeShyft API",
  routes,
  db,
  initDatabase,
  port: env.getNumber("PORT") ?? 3000,
});

void server.start();

export default {
  ...server.bunServer,
  websocket: sockets.websocket,
  fetch(request: Request, bun: Parameters<typeof sockets.handle>[1]) {
    const response = sockets.handle(request, bun);
    return response === null ? server.bunServer.fetch(request, bun) : response;
  },
};

// Export app for testing
export const app = server.app;
