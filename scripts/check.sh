#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.."
fail=0

expect() {
  local want=$1; shift
  local label=$1; shift
  local output
  if output=$("$@" 2>&1); then got=allowed; else got=refused; fi
  if [ "$got" = "$want" ]; then
    echo "ok    $label: $got"
  else
    echo "FAIL  $label: expected $want, got $got"
    echo "$output" | tail -3 | sed 's/^/      /'
    fail=1
  fi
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

echo "Tokens the server must refuse"
user_token=$(curl -s http://localhost:8080/realms/agents/protocol/openid-connect/token \
  -d grant_type=password -d client_id=chat-app -d username=alice -d password=alice \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).access_token))')
expect refused "no token" with_token "" http://localhost:8091/mcp billing-agent list_invoices
expect refused "token for another audience (alice's chat-app token)" with_token "$user_token" http://localhost:8091/mcp billing-agent list_invoices
expect refused "agent asks for a scope it was not given" env SUPPORT_SCOPE="invoices:read" node agents/agent.ts support-agent list_tickets

echo "Agent acting for a signed-in user"
expect allowed "billing agent for alice refunds" for_user alice billing-agent refund_invoice INV-1003
expect refused "billing agent for bob refunds (bob may not approve refunds)" for_user bob billing-agent refund_invoice INV-1004
expect refused "support agent for alice refunds (agent lacks the scope)" for_user alice support-agent refund_invoice INV-1004
expect_log "log names agent and user" '"agent":"billing-agent","user":"alice"'

echo "Revocation"
admin_token() {
  curl -s http://localhost:8080/realms/master/protocol/openid-connect/token \
    -d grant_type=password -d client_id=admin-cli -d username=admin -d password=admin \
    | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).access_token))'
}
client_uuid=$(curl -s -H "Authorization: Bearer $(admin_token)" \
  "http://localhost:8080/admin/realms/agents/clients?clientId=billing-agent" \
  | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d)[0].id))')
set_enabled() {
  curl -s --fail -o /dev/null -X PUT -H "Authorization: Bearer $(admin_token)" -H "Content-Type: application/json" \
    "http://localhost:8080/admin/realms/agents/clients/$client_uuid" -d "{\"clientId\":\"billing-agent\",\"enabled\":$1}" \
    || { echo "FAIL  could not set billing-agent enabled=$1"; fail=1; }
}
trap 'set_enabled true' EXIT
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

# Walks the browser sign-in that Claude Code does (login form, consent, code for token) with curl.
client_metadata_token() {
  local user=$1 client_id=https://claude.ai/oauth/claude-code-client-metadata redirect=http://localhost:54321/callback
  local base=http://localhost:8080 jar verifier challenge page action location code
  jar=$(mktemp)
  verifier=$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("base64url"))')
  challenge=$(node -e 'process.stdout.write(require("crypto").createHash("sha256").update(process.argv[1]).digest("base64url"))' -- "$verifier")
  form_action() { grep -oE 'action="[^"]+"' | head -1 | sed 's/action="//;s/"$//;s/&amp;/\&/g'; }
  page=$(curl -s -c "$jar" -b "$jar" -G $base/realms/agents/protocol/openid-connect/auth \
    --data-urlencode "client_id=$client_id" --data-urlencode "redirect_uri=$redirect" -d response_type=code \
    -d code_challenge="$challenge" -d code_challenge_method=S256 -d state=check \
    --data-urlencode "scope=tickets:read invoices:read invoices:refund" --data-urlencode "resource=http://localhost:8091/mcp")
  action=$(echo "$page" | form_action)
  location=$(curl -s -c "$jar" -b "$jar" -o /dev/null -w "%{redirect_url}" "$action" -d username="$user" -d password="$user")
  if [[ $location != "$redirect"* ]]; then
    page=$(curl -s -c "$jar" -b "$jar" "$location")
    action=$base$(echo "$page" | form_action)
    location=$(curl -s -c "$jar" -b "$jar" -o /dev/null -w "%{redirect_url}" "$action" \
      --data-urlencode "code=$(echo "$page" | grep -oE 'name="code" value="[^"]+"' | sed 's/.*value="//;s/"$//')" -d accept=Yes)
  fi
  code=$(echo "$location" | grep -oE '[?&]code=[^&]+' | cut -d= -f2)
  rm -f "$jar"
  curl -s $base/realms/agents/protocol/openid-connect/token -d grant_type=authorization_code \
    --data-urlencode "client_id=$client_id" --data-urlencode "redirect_uri=$redirect" -d code="$code" \
    -d code_verifier="$verifier" --data-urlencode "resource=http://localhost:8091/mcp" \
    | node -e 'process.stdin.on("data",d=>process.stdout.write(JSON.parse(d).access_token ?? ""))'
}

echo "Real MCP clients sign in with a client metadata document"
expect_status 400 "untrusted metadata URL is refused" https://untrusted.example.com/client.json
alice_claude=$(client_metadata_token alice)
bob_claude=$(client_metadata_token bob)
if [ -z "$alice_claude" ] || [ -z "$bob_claude" ]; then echo "FAIL  sign-in through the client metadata flow returned no token"; fail=1; fi
expect allowed "Claude Code signed in as alice lists invoices" with_token "$alice_claude" http://localhost:8091/mcp claude-code list_invoices
expect allowed "Claude Code signed in as alice refunds" with_token "$alice_claude" http://localhost:8091/mcp claude-code refund_invoice INV-1004
expect refused "Claude Code signed in as bob refunds" with_token "$bob_claude" http://localhost:8091/mcp claude-code refund_invoice INV-1002
expect_log "log names the client and the user" '"agent":"https://claude.ai/oauth/claude-code-client-metadata","user":"alice"'

exit $fail
