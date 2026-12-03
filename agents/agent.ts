import { Client, ClientCredentialsProvider, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const serverUrl = new URL(process.env.MCP_URL ?? 'http://localhost:3000/mcp');
const issuer = process.env.KEYCLOAK_ISSUER ?? 'http://localhost:8080/realms/agents';

const demoAgents: Record<string, { secret: string; scope?: string }> = {
  'support-agent': { secret: 'support-agent-demo-secret' },
  'billing-agent': { secret: 'billing-agent-demo-secret', scope: 'invoices:read invoices:refund' },
};

const [agent, tool, invoiceId] = process.argv.slice(2);
if (!agent || !tool) {
  console.error('Usage: npm run agent -- <shared|support-agent|billing-agent> <tool> [invoiceId]');
  process.exit(1);
}

function authProvider() {
  if (agent === 'shared') {
    const key = process.env.SHARED_KEY ?? 'demo-shared-key';
    return { token: async () => key };
  }
  const config = demoAgents[agent!];
  if (!config) {
    console.error(`Unknown agent ${agent}. Use shared, support-agent or billing-agent.`);
    process.exit(1);
  }
  return new ClientCredentialsProvider({ clientId: agent!, clientSecret: config.secret, scope: config.scope, expectedIssuer: issuer });
}

const repeatSeconds = Number(process.env.REPEAT_EVERY ?? 0);

async function callOnce(client: Client): Promise<boolean> {
  try {
    const result = await client.callTool({ name: tool!, arguments: invoiceId ? { invoiceId } : {} });
    const output = result.content.map((block) => (block.type === 'text' ? block.text : `[${block.type}]`)).join('\n');
    console.log(`${new Date().toLocaleTimeString()} ${agent} -> ${tool}${result.isError ? ' (error)' : ''}\n${output}`);
    return true;
  } catch (error) {
    console.log(`${new Date().toLocaleTimeString()} ${agent} -> ${tool}: refused (${error instanceof Error ? error.message : String(error)})`);
    return false;
  }
}

const client = new Client({ name: agent, version: '0.1.0' });
try {
  await client.connect(new StreamableHTTPClientTransport(serverUrl, { authProvider: authProvider() }));
  let ok = await callOnce(client);
  while (repeatSeconds > 0 && ok) {
    await new Promise((resolve) => setTimeout(resolve, repeatSeconds * 1000));
    ok = await callOnce(client);
  }
  if (!ok) process.exitCode = 1;
} catch (error) {
  console.log(`${agent} -> ${tool}: refused (${error instanceof Error ? error.message : String(error)})`);
  process.exitCode = 1;
} finally {
  await client.close();
}
