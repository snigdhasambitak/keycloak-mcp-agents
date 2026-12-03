# How it works

## Agents acting as themselves

Each agent is a confidential Keycloak client using the client credentials grant. Tool permissions are client scopes:

| Scope | Tool | Given to |
|---|---|---|
| `tickets:read` | `list_tickets` | support agent (default) |
| `invoices:read` | `list_invoices` | billing agent (default) |
| `invoices:refund` | `refund_invoice` | billing agent (optional, must be requested) |

Each scope has an audience mapper that adds the MCP server's URL to `aud`. The server's own client is named after that URL. Keycloak only lets a client introspect tokens issued to it, so this makes the audience the SDK checks and the audience Keycloak checks the same value.

On the server, `requireBearerAuth` from `@modelcontextprotocol/express` checks the token and the audience, and serves the protected resource metadata. Each tool has a `scopeChallenge` built with `requireScopes`. A missing scope returns `403 insufficient_scope`.

## Revocation

The server on port 8091 checks each token with Keycloak's introspection endpoint (`server/tokens.ts`). When a client is disabled, Keycloak reports its tokens as inactive at once. The server on port 8093 verifies signatures locally with `jose` instead: it saves a round trip, but a disabled agent's token keeps working there until it expires. `npm run check` sends the same token to both servers to prove this.

## Agents acting for a user

![Token exchange flow](images/on-behalf-of.png)

1. Alice signs in to `chat-app`. Her token names the agents as audience, because Keycloak only exchanges a token that names the requesting client.
2. The agent exchanges her token through [standard token exchange](https://www.keycloak.org/securing-apps/token-exchange) (`standard.token.exchange.enabled` on the agent's client).
3. The new token has Alice as `sub`, the agent as `azp`, the agent's scopes, and the MCP server as audience.
4. `invoices:refund` has a role scope mapping to `refund-approver`, so Keycloak only grants that scope to subjects holding the role. Bob cannot get it at all. The server checks the role again in `refund_invoice`.

The billing agent's service account also holds `refund-approver`, so the agent can request the refund scope when it acts as itself.

## Real MCP clients

![Client metadata sign-in](images/real-client.png)

Keycloak's [client ID metadata document](https://www.keycloak.org/securing-apps/mcp-authz-server) support lets Claude Code sign in with no client registered up front. Its client ID is a URL, and Keycloak fetches the metadata from it. The realm's `mcp-clients` client policy:

- applies to client IDs on `claude.ai` and `vscode.dev` only (condition `client-id-uri`),
- limits the tokens to this MCP server (`cimd-resource-indicator-allow-list`),
- asks the user for consent on first sign-in.

New clients get `tickets:read` and `invoices:read` by default and may request `invoices:refund`. `npm run check` walks the browser flow with curl (login form, consent, code for token) and calls tools with the result.

## Traps

**Introspection needs the server in the audience.** A server client called `mcp-server` got `active: false` for every token. Name the client after the server's URL.

**A URL as client ID breaks HTTP basic auth.** The colon in `http://` splits the username. Send `client_id` and `client_secret` as form fields.

**The SDK client requests every advertised scope.** If the protected resource metadata lists `scopes_supported`, `ClientCredentialsProvider` requests all of them, even when you pass `scope`. Keycloak refuses with `invalid_scope`. This server does not advertise them.

**A scope with role mappings needs the role.** Keycloak drops a client scope from the token when the subject holds none of the roles mapped to it. That includes service accounts.

**The SDK client checks the resource.** A server whose metadata names another URL is refused, which is why the local-check server is only reached with a token the agent already has.

**Re-enabling a client brings its tokens back.** Unexpired tokens become valid again. Leave the client disabled, or delete it.

**Consent is remembered.** After the first sign-in, Keycloak skips the consent page and redirects straight back with a code.

## Adapting this to your own server

1. Create one client scope per tool permission, each with an audience mapper for your server's URL.
2. Create one confidential client per agent, with `fullScopeAllowed` off and only its scopes.
3. Create a client for your server named after its URL, used only for introspection.
4. For agents acting for users, enable standard token exchange on the agent's client and put the agent in the user token's audience.
5. Protect each tool with `requireScopes`, and check user roles in the tool where it matters.
