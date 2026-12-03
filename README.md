# keycloak-mcp-agents

[![check](https://github.com/snigdhasambitak/keycloak-mcp-agents/actions/workflows/check.yml/badge.svg)](https://github.com/snigdhasambitak/keycloak-mcp-agents/actions/workflows/check.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Give each AI agent its own identity and its own permissions when it calls your MCP tools, using only what Keycloak and the MCP SDK already provide.

## The problem

Most teams connect agents to internal tools with one shared API key. Then:

- every agent can call every tool, including the dangerous ones,
- the log says "someone with the key" did it,
- you cannot cut off one misbehaving agent without breaking all the others.

## What this demo shows

Two agents call the same MCP server with three tools.

| | Shared key | Keycloak |
|---|---|---|
| Support agent lists tickets | allowed | allowed |
| Support agent lists invoices | allowed | refused |
| Support agent refunds an invoice | allowed | refused |
| Billing agent refunds an invoice | allowed | allowed |
| Log says who did it | "shared-key" | `support-agent`, `billing-agent` |
| Cut off one agent | rotate the key for everyone | disable it in Keycloak, the next call fails |

No custom auth code: Keycloak issues and checks the tokens, the MCP SDK enforces them.

## Run it

Needs Docker and Node 24 or later.

```
docker compose up -d --build
npm install
npm run check
```

`npm run check` runs every row of the table above against the running containers and prints `ok` or `FAIL` for each.

Call a tool as a given agent:

```
npm run agent -- support-agent list_tickets
npm run agent -- support-agent refund_invoice INV-1002
npm run agent -- billing-agent refund_invoice INV-1002
MCP_URL=http://localhost:3001/mcp npm run agent -- shared refund_invoice INV-1001
```

See who did what:

```
docker compose logs mcp-server
```

```
{"agent":"support-agent","tool":"refund_invoice","outcome":"denied","reason":"missing scope invoices:refund"}
{"agent":"billing-agent","tool":"refund_invoice","args":{"invoiceId":"INV-1002"},"outcome":"allowed"}
```

## Cut off one agent

Start an agent that calls a tool every 3 seconds:

```
REPEAT_EVERY=3 npm run agent -- billing-agent list_invoices
```

Open http://localhost:8080/admin (user `admin`, password `admin`), go to the `agents` realm, Clients, `billing-agent`, and switch Enabled off. Its next call is refused. The support agent keeps working. Keycloak records every agent login, and the refusal (`CLIENT_LOGIN_ERROR`, `client_disabled`), on the Events page of the `agents` realm.

## How it works

**Keycloak** (`keycloak/agents-realm.json`):

- Each agent is a confidential client using the client credentials grant, so each agent has its own secret and its own tokens.
- Each tool permission is a client scope (`tickets:read`, `invoices:read`, `invoices:refund`). An agent only gets the scopes assigned to it. Asking for any other scope is refused with `invalid_scope`.
- Every scope carries an audience mapper that puts the MCP server's URL in the token's `aud` claim, so other services that check the audience reject it.
- The MCP server is itself a client whose client ID is its URL. Keycloak only lets a client introspect tokens issued for it, and this makes the audience the SDK checks and the audience Keycloak checks the same value.

**MCP server** (`server/server.ts`), using the official MCP TypeScript SDK v2:

- `requireBearerAuth` rejects requests without a valid token and serves the protected resource metadata, so clients find Keycloak on their own.
- The token check asks Keycloak's introspection endpoint on every request. That is what makes disabling an agent take effect immediately.
- Each tool has a `scopeChallenge` (`requireScopes`). A missing scope returns `403 insufficient_scope` and is written to the audit log.

**Agents** (`agents/agent.ts`) use the SDK's `ClientCredentialsProvider`. They are scripted, not language models, so the demo is free and repeatable. Any MCP client that supports client credentials works the same way.

## Limits

- Demo only: `start-dev`, plain HTTP, and secrets in the realm file.
- Introspection on every call costs one round trip to Keycloak per request. Verifying the token's signature locally is faster, but then a disabled agent keeps working until its token expires (5 minutes here).
- Re-enabling a client makes its unexpired tokens valid again. To cut an agent off for good, leave it disabled or delete the client.
- Agents act as themselves here. Acting on behalf of a signed-in user (token exchange, or ID-JAG) is not covered yet.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
