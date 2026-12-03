#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
fail=0

expect() {
  local want=$1; shift
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then got=allowed; else got=refused; fi
  if [ "$got" = "$want" ]; then echo "ok    $label: $got"; else echo "FAIL  $label: expected $want, got $got"; fail=1; fi
}

expect_log() {
  local label=$1 pattern=$2
  if docker compose logs --no-log-prefix mcp-server | grep -q "$pattern"; then echo "ok    $label"; else echo "FAIL  $label: no log line matching $pattern"; fail=1; fi
}

expect_status() {
  local want=$1 label=$2 client_id=$3
  local got
  got=$(curl -s -o /dev/null -w "%{http_code}" -G http://localhost:8080/realms/agents/protocol/openid-connect/auth \
    --data-urlencode "client_id=$client_id" --data-urlencode "redirect_uri=http://localhost:54321/callback" \
    -d response_type=code -d code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM -d code_challenge_method=S256 \
    --data-urlencode "resource=http://localhost:8091/mcp")
  if [ "$got" = "$want" ]; then echo "ok    $label: HTTP $got"; else echo "FAIL  $label: expected HTTP $want, got $got"; fail=1; fi
}

shared() { MCP_URL=http://localhost:8092/mcp node agents/agent.ts shared "$@"; }
agent() { node agents/agent.ts "$@"; }
for_user() { local user=$1; shift; ON_BEHALF_OF=$user node agents/agent.ts "$@"; }
with_token() { local token=$1 url=$2; shift 2; ACCESS_TOKEN=$token MCP_URL=$url node agents/agent.ts "$@"; }

docker compose up -d --force-recreate --wait mcp-server mcp-server-local-check mcp-server-shared-key >/dev/null 2>&1

echo "Before: one shared key"
expect allowed "shared key lists tickets" shared list_tickets
expect allowed "shared key refunds an invoice" shared refund_invoice INV-1001

echo "After: one identity per agent"
expect allowed "support agent lists tickets" agent support-agent list_tickets
expect refused "support agent lists invoices" agent support-agent list_invoices
expect refused "support agent refunds" agent support-agent refund_invoice INV-1002
expect allowed "billing agent lists invoices" agent billing-agent list_invoices
expect allowed "billing agent refunds" agent billing-agent refund_invoice INV-1002

echo "Agent acting for a signed-in user"
expect allowed "billing agent for alice refunds" for_user alice billing-agent refund_invoice INV-1003
expect refused "billing agent for bob refunds (bob may not approve refunds)" for_user bob billing-agent refund_invoice INV-1004
expect refused "support agent for alice refunds (agent lacks the scope)" for_user alice support-agent refund_invoice INV-1004
expect_log "log names agent and user" '"agent":"billing-agent","user":"alice","tool":"refund_invoice"'

echo "Revocation"
admin_token=$(curl -s http://localhost:8080/realms/master/protocol/openid-connect/token \
  -d grant_type=password -d client_id=admin-cli -d username=admin -d password=admin \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).access_token))')
client_uuid=$(curl -s -H "Authorization: Bearer $admin_token" \
  "http://localhost:8080/admin/realms/agents/clients?clientId=billing-agent" \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d)[0].id))')
set_enabled() {
  curl -s -o /dev/null -X PUT -H "Authorization: Bearer $admin_token" -H "Content-Type: application/json" \
    "http://localhost:8080/admin/realms/agents/clients/$client_uuid" -d "{\"clientId\":\"billing-agent\",\"enabled\":$1}"
}
issued_token=$(curl -s http://localhost:8080/realms/agents/protocol/openid-connect/token \
  -d grant_type=client_credentials -d client_id=billing-agent -d client_secret=billing-agent-demo-secret \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).access_token))')
set_enabled false
expect refused "disabled billing agent lists invoices" agent billing-agent list_invoices
expect refused "disabled agent's existing token, server asks Keycloak" with_token "$issued_token" http://localhost:8091/mcp billing-agent list_invoices
expect allowed "disabled agent's existing token, server checks locally (until it expires)" with_token "$issued_token" http://localhost:8093/mcp billing-agent list_invoices
expect_log "refused token is logged" '"agent":"billing-agent (claimed, unverified)","tool":"-","outcome":"token refused"' 
expect allowed "support agent still works" agent support-agent list_tickets
set_enabled true
expect allowed "re-enabled billing agent lists invoices" agent billing-agent list_invoices

echo "Real MCP clients sign in with a client metadata document"
expect_status 200 "Claude Code gets the login page" https://claude.ai/oauth/claude-code-client-metadata
expect_status 400 "untrusted metadata URL is refused" https://untrusted.example.com/client.json

exit $fail
