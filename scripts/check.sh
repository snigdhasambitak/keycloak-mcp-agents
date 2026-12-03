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

shared() { MCP_URL=http://localhost:3001/mcp node agents/agent.ts shared "$@"; }
agent() { node agents/agent.ts "$@"; }

echo "Before: one shared key"
expect allowed "shared key lists tickets" shared list_tickets
expect allowed "shared key refunds an invoice" shared refund_invoice INV-1001

echo "After: one identity per agent"
expect allowed "support agent lists tickets" agent support-agent list_tickets
expect refused "support agent lists invoices" agent support-agent list_invoices
expect refused "support agent refunds" agent support-agent refund_invoice INV-1002
expect allowed "billing agent lists invoices" agent billing-agent list_invoices
expect allowed "billing agent refunds" agent billing-agent refund_invoice INV-1002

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
set_enabled false
expect refused "disabled billing agent lists invoices" agent billing-agent list_invoices
expect allowed "support agent still works" agent support-agent list_tickets
set_enabled true
expect allowed "re-enabled billing agent lists invoices" agent billing-agent list_invoices

exit $fail
