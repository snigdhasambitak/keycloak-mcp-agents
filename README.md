# keycloak-mcp-agents

[![check](https://github.com/snigdhasambitak/keycloak-mcp-agents/actions/workflows/check.yml/badge.svg)](https://github.com/snigdhasambitak/keycloak-mcp-agents/actions/workflows/check.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Stop sharing one API key between your AI agents. This demo gives each agent its own identity and permissions on an MCP server, using Keycloak and the official MCP TypeScript SDK.

![One shared key compared with one identity per agent](docs/images/before-after.png)

## Highlights

- **Per-agent permissions.** Each agent is a Keycloak client, and each tool permission is a client scope.
- **Revoke one agent.** Disable it in Keycloak, and its next call fails while the other agents keep working.
- **Agents acting for users.** Through token exchange, a call is allowed only if the agent has the scope and the user has the role.
- **Real clients.** Claude Code and VS Code sign in through client metadata documents, with no client registered up front.
- **Audit log.** Every call is logged with the agent, the user and the outcome, refusals included.
- **Every claim is tested.** `npm run check` proves each item above, in CI, on every change.

## Quick start

Requires Docker and Node 24 or later.

```sh
docker compose up -d --build
npm install
npm run check
```

```
After: one identity per agent
ok    support agent lists tickets: allowed
ok    support agent refunds: refused
ok    billing agent refunds: allowed
Agent acting for a signed-in user
ok    billing agent for alice refunds: allowed
ok    billing agent for bob refunds (bob may not approve refunds): refused
...
```

## Try it by hand

```sh
npm run agent -- support-agent refund_invoice INV-1002     # refused
npm run agent -- billing-agent refund_invoice INV-1002     # allowed
ON_BEHALF_OF=bob npm run agent -- billing-agent refund_invoice INV-1003   # refused
docker compose logs mcp-server                             # who did what
```

To cut off one agent, start `REPEAT_EVERY=3 npm run agent -- billing-agent list_invoices`. Then, in the [admin console](http://localhost:8080/admin) (`admin` / `admin`), open the `agents` realm, go to Clients, then `billing-agent`, and switch Enabled off.

To connect Claude Code, run `claude mcp add --transport http helpdesk http://localhost:8091/mcp`. Then run `/mcp` and sign in as `alice` / `alice`.

## How it works

| Piece | Where | What it does |
|---|---|---|
| Keycloak realm | [`keycloak/agents-realm.json`](keycloak/agents-realm.json) | Agents, scopes, audience, users, roles, token exchange, client metadata policy |
| MCP server | [`server/`](server) | SDK bearer auth, a scope check per tool, a role check for refunds, the audit log |
| Agents | [`agents/agent.ts`](agents/agent.ts) | Scripted MCP clients: client credentials, or token exchange for a user |
| Checks | [`scripts/check.sh`](scripts/check.sh) | Runs every scenario against the containers |

Read [docs/how-it-works.md](docs/how-it-works.md) for the flows, the Keycloak settings that matter, and the traps hit while building this.

| Port | Server |
|---|---|
| 8080 | Keycloak |
| 8091 | MCP server, asks Keycloak about every token (instant revocation) |
| 8092 | MCP server with one shared key (the "before") |
| 8093 | MCP server, checks signatures locally (faster, but revocation waits for expiry) |

## Limitations

- **Demo settings only:** Keycloak in dev mode, plain HTTP, and secrets in the realm file. The ports are bound to localhost.
- **No browser in the user sign-in:** users sign in to the chat app with a password grant, so the demo runs headless.
- **Experimental Keycloak features:** client metadata documents and resource indicators.
- **Revoking a user's token** does not revoke tokens already exchanged from it, so keep lifetimes short.
- **Not covered:** cross-app access (ID-JAG).

## Related work

- [Keycloak: MCP authorization server guide](https://www.keycloak.org/securing-apps/mcp-authz-server)
- [MCP security tutorial](https://modelcontextprotocol.io/docs/tutorials/security)
- [Couchbase: MCP server with Keycloak, machine-to-machine](https://www.couchbase.com/developers/tutorials/mcp-server-oauth-keycloak-m2m-setup/)
- [augmentia-de/keycloak-mcp-sample](https://github.com/augmentia-de/keycloak-mcp-sample)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately as described in [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE)
