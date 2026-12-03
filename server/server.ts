import type { NextFunction, Request, Response } from 'express';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/express';
import {
  createMcpExpressApp,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { AuthInfo, OAuthMetadata, ScopeChallengeHandler } from '@modelcontextprotocol/server';
import { createMcpHandler, fromJsonSchema, McpServer, OAuthError, OAuthErrorCode, requireScopes } from '@modelcontextprotocol/server';

import { audit } from './audit.ts';
import { invoices, refund, tickets } from './data.ts';

type Mode = 'shared-key' | 'keycloak';

const mode = (process.env.AUTH_MODE ?? 'keycloak') as Mode;
if (mode !== 'shared-key' && mode !== 'keycloak') {
  console.error('AUTH_MODE must be shared-key or keycloak');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 3000);
const publicUrl = new URL(process.env.MCP_PUBLIC_URL ?? `http://localhost:${port}/mcp`);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Set ${name}`);
    process.exit(1);
  }
  return value;
}

function caller(authInfo: AuthInfo | undefined): string {
  return authInfo?.clientId ?? 'shared-key';
}

function guarded(scope: string, tool: string): ScopeChallengeHandler {
  const check = requireScopes(scope);
  return async (context) => {
    const challenge = await check(context);
    if (challenge) audit({ agent: caller(context.authInfo), tool, outcome: 'denied', reason: `missing scope ${scope}` });
    return challenge;
  };
}

const refundInput = fromJsonSchema<{ invoiceId: string }>({
  type: 'object',
  properties: { invoiceId: { type: 'string', description: 'Invoice id, for example INV-1002' } },
  required: ['invoiceId'],
  additionalProperties: false,
});

function text(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }] };
}

function buildServer(): McpServer {
  const server = new McpServer({ name: 'helpdesk-and-billing', version: '0.1.0' });
  const scoped = mode === 'keycloak';

  server.registerTool(
    'list_tickets',
    { description: 'List open support tickets', scopeChallenge: scoped ? guarded('tickets:read', 'list_tickets') : undefined },
    async (ctx) => {
      audit({ agent: caller(ctx.http?.authInfo), tool: 'list_tickets', outcome: 'allowed' });
      return text(tickets);
    },
  );

  server.registerTool(
    'list_invoices',
    { description: 'List customer invoices', scopeChallenge: scoped ? guarded('invoices:read', 'list_invoices') : undefined },
    async (ctx) => {
      audit({ agent: caller(ctx.http?.authInfo), tool: 'list_invoices', outcome: 'allowed' });
      return text(invoices);
    },
  );

  server.registerTool(
    'refund_invoice',
    {
      description: 'Refund an invoice in full',
      inputSchema: refundInput,
      scopeChallenge: scoped ? guarded('invoices:refund', 'refund_invoice') : undefined,
    },
    async ({ invoiceId }, ctx) => {
      const result = refund(invoiceId);
      audit({ agent: caller(ctx.http?.authInfo), tool: 'refund_invoice', args: { invoiceId }, outcome: result.ok ? 'allowed' : 'failed', reason: result.ok ? undefined : result.error });
      return result.ok ? text(result.invoice) : { ...text({ error: result.error }), isError: true };
    },
  );

  return server;
}

function sharedKeyAuth(key: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.headers.authorization === `Bearer ${key}`) return next();
    res.status(401).json({ error: 'invalid_token' });
  };
}

async function keycloakAuth() {
  const keycloakUrl = requireEnv('KEYCLOAK_URL');
  const realm = process.env.KEYCLOAK_REALM ?? 'agents';
  const clientSecret = requireEnv('MCP_CLIENT_SECRET');
  const base = `${keycloakUrl}/realms/${realm}`;
  const discovery = await fetch(`${base}/.well-known/openid-configuration`);
  if (!discovery.ok) throw new Error(`Keycloak discovery returned HTTP ${discovery.status}`);
  const oauthMetadata = (await discovery.json()) as OAuthMetadata & { introspection_endpoint: string };
  const introspectionUrl = oauthMetadata.introspection_endpoint.replace(new URL(oauthMetadata.issuer).origin, keycloakUrl);

  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token) {
      const response = await fetch(introspectionUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: publicUrl.href, client_secret: clientSecret, token }),
      });
      if (!response.ok) throw new Error(`Keycloak introspection returned HTTP ${response.status}`);
      const claims = (await response.json()) as { active: boolean; client_id?: string; scope?: string; exp?: number; aud?: string | string[] };
      if (!claims.active || !claims.client_id || !claims.exp) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token is not active');
      }
      const audiences = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
      const resource = audiences.find((a) => a.replace(/\/$/, '') === publicUrl.href.replace(/\/$/, ''));
      return {
        token,
        clientId: claims.client_id,
        scopes: claims.scope ? claims.scope.split(' ') : [],
        expiresAt: claims.exp,
        resource: resource ? new URL(resource) : undefined,
      };
    },
  };

  return {
    metadata: mcpAuthMetadataRouter({
      oauthMetadata,
      resourceServerUrl: publicUrl,
      resourceName: 'Helpdesk and billing tools',
      dangerouslyAllowInsecureIssuerUrl: oauthMetadata.issuer.startsWith('http://localhost'),
    }),
    gate: requireBearerAuth({
      verifier,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(publicUrl),
      expectedResource: publicUrl,
    }),
  };
}

const app = createMcpExpressApp({ host: '0.0.0.0', allowedHosts: ['localhost', '127.0.0.1', publicUrl.hostname] });
const mcp = toNodeHandler(createMcpHandler(buildServer));

if (mode === 'shared-key') {
  app.all('/mcp', sharedKeyAuth(requireEnv('SHARED_KEY')), (req, res) => void mcp(req, res, req.body));
} else {
  const { metadata, gate } = await keycloakAuth();
  app.use(metadata);
  app.all('/mcp', gate, (req, res) => void mcp(req, res, req.body));
}

app.listen(port, () => console.log(`MCP server on ${publicUrl.href} (auth: ${mode})`));
