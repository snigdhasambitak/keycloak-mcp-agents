import { Client, ClientCredentialsProvider, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const serverUrl = new URL(process.env.MCP_URL ?? 'http://localhost:8091/mcp');
const resource = process.env.MCP_RESOURCE ?? 'http://localhost:8091/mcp';
const issuer = process.env.KEYCLOAK_ISSUER ?? 'http://localhost:8080/realms/agents';
const tokenEndpoint = `${issuer}/protocol/openid-connect/token`;
const onBehalfOf = process.env.ON_BEHALF_OF;

const demoAgents: Record<string, { secret: string; scope?: string }> = {
  'support-agent': { secret: 'support-agent-demo-secret', scope: process.env.SUPPORT_SCOPE ?? 'tickets:read' },
  'billing-agent': { secret: 'billing-agent-demo-secret', scope: 'invoices:read invoices:refund' },
};

const [agent, tool, invoiceId] = process.argv.slice(2);
if (!agent || !tool) {
  console.error('Usage: [ON_BEHALF_OF=alice] npm run agent -- <shared|support-agent|billing-agent> <tool> [invoiceId]');
  process.exit(1);
}

async function postToken(form: Record<string, string>): Promise<string> {
  const response = await fetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  });
  const body = (await response.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!response.ok || !body.access_token) throw new Error(`${body.error ?? response.status}: ${body.error_description ?? 'no token'}`);
  return body.access_token;
}

async function tokenForUser(username: string, clientId: string, clientSecret: string, scope?: string): Promise<string> {
  const userToken = await postToken({ grant_type: 'password', client_id: 'chat-app', username, password: username });
  return postToken({
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    client_id: clientId,
    client_secret: clientSecret,
    subject_token: userToken,
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    audience: resource,
    ...(scope ? { scope } : {}),
  });
}

async function authProvider() {
  if (process.env.ACCESS_TOKEN !== undefined) {
    const token = process.env.ACCESS_TOKEN;
    return { token: async () => token };
  }
  if (agent === 'shared') {
    const key = process.env.SHARED_KEY ?? 'demo-shared-key';
    return { token: async () => key };
  }
  const config = demoAgents[agent!];
  if (!config) {
    console.error(`Unknown agent ${agent}. Use shared, support-agent or billing-agent.`);
    process.exit(1);
  }
  if (onBehalfOf) {
    const token = await tokenForUser(onBehalfOf, agent!, config.secret, config.scope);
    return { token: async () => token };
  }
  return new ClientCredentialsProvider({ clientId: agent!, clientSecret: config.secret, scope: config.scope, expectedIssuer: issuer });
}

const label = onBehalfOf ? `${agent} for ${onBehalfOf}` : agent;

const repeatSeconds = Number(process.env.REPEAT_EVERY ?? 0);

async function callOnce(client: Client): Promise<boolean> {
  try {
    const result = await client.callTool({ name: tool!, arguments: invoiceId ? { invoiceId } : {} });
    const output = result.content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n');
    console.log(`${new Date().toLocaleTimeString()} ${label} -> ${tool}${result.isError ? ' (error)' : ''}\n${output}`);
    return !result.isError;
  } catch (error) {
    console.log(`${new Date().toLocaleTimeString()} ${label} -> ${tool}: refused (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
}

const client = new Client({ name: agent, version: '0.1.0' });
try {
  await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: await authProvider() }));
  let ok = await callOnce(client);
  while (repeatSeconds > 0 && ok) {
    await new Promise((resolve) => setTimeout(resolve, repeatSeconds * 1000));
    ok = await callOnce(client);
  }
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.log(`${label} -> ${tool}: refused (${error instanceof Error ? error.message : String(error)})`);
  process.exitCode = 1;
} finally {
  await client.close();
}
