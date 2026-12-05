import type { NextFunction, Request, Response } from 'express';
import {
  createMcpExpressApp,
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthMetadataRouter,
  requireBearerAuth,
} from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { OAuthMetadata, ScopeChallengeHandler } from '@modelcontextprotocol/server';
import { createMcpHandler, fromJsonSchema, McpServer, requireScopes } from '@modelcontextprotocol/server';

import { audit, auditRefusedTokens } from './audit.ts';
import { invoices, refund, tickets } from './data.ts';
import { callerOf, introspectionVerifier, localJwtVerifier } from './tokens.ts';

type Mode = 'shared-key' | 'keycloak';
type TokenCheck = 'introspection' | 'local';

const REFUND_ROLE = 'refund-approver';

const mode = (process.env.AUTH_MODE ?? 'keycloak') as Mode;
const tokenCheck = (process.env.TOKEN_CHECK ?? 'introspection') as TokenCheck;
if (mode !== 'shared-key' && mode !== 'keycloak') {
  console.error('AUTH_MODE must be shared-key or keycloak');
  process.exit(1);
}
if (tokenCheck !== 'introspection' && tokenCheck !== 'local') {
  console.error('TOKEN_CHECK must be introspection or local');
  process.exit(1);
}
const port = Number(process.env.PORT ?? 8091);
const publicUrl = new URL(process.env.MCP_PUBLIC_URL ?? `http://localhost:${port}/mcp`);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`Set ${name}`);
    process.exit(1);
  }
  return value;
}

function guarded(scope: string, tool: string): ScopeChallengeHandler {
  const check = requireScopes(scope);
  return async (context) => {
    const challenge = await check(context);
    if (challenge) audit({ ...callerOf(context.authInfo), tool, outcome: 'denied', reason: `missing scope ${scope}` });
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

function errorText(message: string) {
  return { ...text({ error: message }), isError: true };
}

function buildServer(): McpServer {
  const server = new McpServer({ name: 'helpdesk-and-billing', version: '0.2.0' });
  const scoped = mode === 'keycloak';

  server.registerTool(
    'list_tickets',
    { description: 'List open support tickets', scopeChallenge: scoped ? guarded('tickets:read', 'list_tickets') : undefined },
    async (ctx) => {
      audit({ ...callerOf(ctx.http?.authInfo), tool: 'list_tickets', outcome: 'allowed' });
      return text(tickets);
    },
  );

  server.registerTool(
    'list_invoices',
    { description: 'List customer invoices', scopeChallenge: scoped ? guarded('invoices:read', 'list_invoices') : undefined },
    async (ctx) => {
      audit({ ...callerOf(ctx.http?.authInfo), tool: 'list_invoices', outcome: 'allowed' });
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
      const caller = callerOf(ctx.http?.authInfo);
      if (caller.user && !caller.roles.includes(REFUND_ROLE)) {
        audit({ ...caller, tool: 'refund_invoice', args: { invoiceId }, outcome: 'denied', reason: `user lacks role ${REFUND_ROLE}` });
        return errorText(`${caller.user} may not approve refunds`);
      }
      const result = refund(invoiceId);
      audit({ ...caller, tool: 'refund_invoice', args: { invoiceId }, outcome: result.ok ? 'allowed' : 'failed', reason: result.ok ? undefined : result.error });
      return result.ok ? text(result.invoice) : errorText(result.error);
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
  const discovery = await fetch(`${keycloakUrl}/realms/${realm}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000) });
  if (!discovery.ok) throw new Error(`Keycloak discovery returned HTTP ${discovery.status}`);
  const oauthMetadata = (await discovery.json()) as OAuthMetadata & { introspection_endpoint: string; jwks_uri: string };
  const internal = (url: string) => url.replace(new URL(oauthMetadata.issuer).origin, keycloakUrl);

  const verifier =
    tokenCheck === 'local'
      ? localJwtVerifier(internal(oauthMetadata.jwks_uri), oauthMetadata.issuer, publicUrl)
      : introspectionVerifier(internal(oauthMetadata.introspection_endpoint), publicUrl, requireEnv('MCP_CLIENT_SECRET'));

  return {
    metadata: mcpAuthMetadataRouter({
      oauthMetadata,
      resourceServerUrl: publicUrl,
      resourceName: 'Helpdesk and billing tools',
      dangerouslyAllowInsecureIssuerUrl: new URL(oauthMetadata.issuer).hostname === 'localhost',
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
  app.all('/mcp', auditRefusedTokens, sharedKeyAuth(requireEnv('SHARED_KEY')), (req, res) => void mcp(req, res, req.body));
} else {
  const { metadata, gate } = await keycloakAuth();
  app.use(metadata);
  app.all('/mcp', auditRefusedTokens, gate, (req, res) => void mcp(req, res, req.body));
}

app.listen(port, () => console.log(`MCP server on port ${port} for ${publicUrl.href} (auth: ${mode}${mode === 'keycloak' ? `, token check: ${tokenCheck}` : ''})`));
