# Contributing

Issues and pull requests are welcome, especially:

- other MCP clients or agent frameworks wired to the same Keycloak setup,
- acting on behalf of a signed-in user (token exchange or ID-JAG),
- the same demo with another identity provider.

The rule for changes: use what Keycloak and the MCP SDK already provide before writing auth code.

Before opening a pull request:

```
docker compose up -d --build
npm ci
npm run typecheck
npm run check
```

CI runs the same steps on every pull request.
