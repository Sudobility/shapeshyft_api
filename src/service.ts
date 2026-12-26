/**
 * @fileoverview ShapeShyft's instance of @sudobility/shapeshyft_service
 * @description Everything product-specific is decided here: key prefixes,
 * where provider credentials come from (per-entity LLM keys), and the routes
 * only ShapeShyft has.
 */

import type { Hono } from "hono";
import {
  createInvitationEmailSender,
  createShapeshyftService,
} from "@sudobility/shapeshyft_service";
import { firebaseAuth } from "./auth";
import { mcp } from "./mcp";
import { db } from "./db";
import { serviceTables } from "./db/schema";
import { encryption } from "./lib/encryption";
import { env } from "./lib/env-helper";
import { readPeerAddress } from "./lib/peer-address";
import { createLlmKeyCredentialResolver } from "./credentials/llm-key-resolver";
import { endpointBinding } from "./schemas/endpoint-binding";
import { createKeysRouter } from "./routes/keys";
import { createSiteLlmKeysRouter } from "./routes/site-llm-keys";
import providerSyncRouter from "./routes/provider-sync";
import { sockets } from "./extension-runtime";
import { createImageProvider } from "./image-provider";

export const service = createShapeshyftService({
  db: db as any, // drizzle instances can differ under bun link
  tables: serviceTables,
  keyPrefixes: { user: "shyft_", entity: "shyftent" },
  encryption,
  auth: {
    ...firebaseAuth,
    // Routes also accept the MCP server's access tokens, resolved to the user
    // who approved the connection. MCP tools reach the routes with one.
    verifyIdToken: mcp.wrapVerifyIdToken(firebaseAuth.verifyIdToken),
  },
  email: createInvitationEmailSender({
    productName: "ShapeShyft",
    resendApiKey: env.get("RESEND_API_KEY"),
    senderEmail: env.get("RESEND_SENDER_EMAIL"),
    senderName: env.get("RESEND_SENDER_NAME"),
    appUrl: env.get("APP_URL"),
  }),
  credentials: createLlmKeyCredentialResolver({
    db,
    encryption,
    lmStudioTimeoutMs: env.getNumber("LM_STUDIO_TIMEOUT_MS"),
  }),
  getPeerAddress: readPeerAddress,
  endpointBinding,
  createProvider: createImageProvider,
  extensionDispatcher: sockets,
  revenueCatApiKey: env.get("REVENUECAT_API_KEY"),
});

/**
 * ShapeShyft-only admin routes. Mounted before the shared admin routes so the
 * literal "self" is matched here rather than taken as an entity slug.
 */
export function mountShapeshyftRoutes(admin: Hono): void {
  admin.route("/entities/self/providers", providerSyncRouter);
  admin.route("/site/llm-keys", createSiteLlmKeysRouter(service.ctx));
  admin.route("/entities/:entitySlug/keys", createKeysRouter(service.ctx));
}

export const routes = service.buildRoutes({
  mountAdmin: mountShapeshyftRoutes,
});
