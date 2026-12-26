/**
 * @fileoverview Site-wide LLM key tools (`src/routes/site-llm-keys.ts`).
 *
 * Platform-level provider keys, owned by no entity: the fallback for an
 * entity provider key saved without a secret. Every route requires a site
 * administrator (403 otherwise), so these tools are of no use to anyone else.
 *
 * KEEP IN SYNC with the routes and `src/schemas/site-llm-keys.ts`.
 */

import { z } from "zod";
import type { ToolSpec } from "@sudobility/mcp_service";
import { providerArg } from "./keys";

const SITE_KEYS = "/api/v1/site/llm-keys";

const adminOnly =
  "Site administrators only: 403 'Site admin access required' for everyone else.";

const keyIdArg = z
  .string()
  .uuid()
  .describe("Site-wide LLM key UUID (from list_site_llm_keys)");

export const siteLlmKeyTools: ToolSpec[] = [
  {
    name: "list_site_llm_keys",
    description:
      "List the platform's site-wide LLM provider keys (GET /api/v1/site/llm-keys), the fallback " +
      "used when an entity's provider key has no secret of its own. Secrets are never returned: " +
      "each item has uuid, key_name, provider, has_api_key, endpoint_url, is_active, created_by. " +
      adminOnly,
    route: `GET ${SITE_KEYS}`,
  },
  {
    name: "get_site_llm_key",
    description:
      "Get one site-wide LLM provider key by UUID (GET /api/v1/site/llm-keys/:keyId). " +
      "The secret itself is never returned. " +
      adminOnly,
    route: `GET ${SITE_KEYS}/:keyId`,
    input: { keyId: keyIdArg },
  },
  {
    name: "create_site_llm_key",
    description:
      "Store a site-wide provider API key (POST /api/v1/site/llm-keys). The value is encrypted " +
      "at rest and can never be read back. `api_key` is required for every provider except the " +
      "self-hosted ones (`lm_studio`, `self_hosted_audio`), which require `endpoint_url` instead. " +
      adminOnly,
    route: `POST ${SITE_KEYS}`,
    input: {
      key_name: z
        .string()
        .min(1)
        .max(255)
        .describe("Label for the key, e.g. 'Platform OpenAI'"),
      provider: providerArg,
      api_key: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Provider secret; required unless the provider is self-hosted"
        ),
      endpoint_url: z
        .string()
        .url()
        .optional()
        .describe(
          "Base URL of the self-hosted server; required for lm_studio and self_hosted_audio"
        ),
    },
  },
  {
    name: "update_site_llm_key",
    description:
      "Update a site-wide LLM provider key (PUT /api/v1/site/llm-keys/:keyId): rotate the secret, " +
      "rename it, change the endpoint URL, or toggle `is_active`. Only the fields you pass are " +
      "changed. " +
      adminOnly,
    route: `PUT ${SITE_KEYS}/:keyId`,
    input: {
      keyId: keyIdArg,
      key_name: z.string().min(1).max(255).optional().describe("New label"),
      api_key: z
        .string()
        .min(1)
        .optional()
        .describe("New secret value (rotation)"),
      endpoint_url: z
        .string()
        .url()
        .optional()
        .describe("New base URL of the self-hosted server"),
      is_active: z
        .boolean()
        .optional()
        .describe("false disables the key without deleting it"),
    },
  },
  {
    name: "delete_site_llm_key",
    description:
      "Delete a site-wide LLM provider key (DELETE /api/v1/site/llm-keys/:keyId). Irreversible: " +
      "entity keys relying on it as their fallback stop working. " +
      adminOnly,
    route: `DELETE ${SITE_KEYS}/:keyId`,
    input: { keyId: keyIdArg },
  },
];
