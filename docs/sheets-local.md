# Connect Google Sheets on this workstation

## 1. Connect your own account

If your administrator already enabled Sheets, skip directly to [reading cells](#4-read-the-real-cells) after linking. In **Connectors → Google Sheets → Connect**, approve access in the browser, return to the same Desktop view and choose **Check connection**. Verify the masked account before confirming.

- **Connect directly** sends read requests to Google.
- **Connect via Composio** appears when the project key is configured. Composio receives the Google access token, spreadsheet ID, range and results. The refresh token and client secret stay with kAI. Disconnect and reconnect to change this choice.

Google grants read access to all spreadsheets available to this account. Attach Sheets only to agents you trust with that access. Cells may reach the chat model. For shared agents each person connects separately. The agent creator's grant is never lent to a teammate.

## 2. Create one Google web client

In a Google project you control, [enable the Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com). In [Google Auth Platform](https://console.cloud.google.com/auth/overview), complete Branding and Audience. For Gmail select External, leave it in Testing for this first run and add your own email as a test user. Under Data Access request `openid`, `email` and `https://www.googleapis.com/auth/spreadsheets.readonly`. External Testing with this scope [expires refresh tokens after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).

Under **Clients → Create client → Web application**, register this exact **Authorized redirect URI** without a trailing slash.

```text
http://127.0.0.1:8002/mcp-connectors/oauth/sheets/callback
```

Keep the client secret private. The existing desktop sign-in client is separate. The [Google web flow](https://developers.google.com/identity/protocols/oauth2/web-server) supports local redirects. kAI permits HTTP only for this exact local Sheets callback.

## 3. One-time private operator setup

Use a kai-iac checkout with the Sheets and Composio delivery targets installed. In a private operator terminal, run `make check` from that checkout.

Stop on any failure. For initial enrollment run each applicable command once. These operations refuse to overwrite existing records. Use the Composio key at the hidden prompt only. The Sheets prompt takes only the Google web client ID and client secret. OpenBao administrator authentication is separate. It generates the encryption key and fixes the callback to the local URL above.

```sh
make kai-sheets
# Optional. Skip if already enrolled.
make kai-composio
```

If you retry `make kai-sheets`, enter the same web credentials. A matching configuration preserves the stored encryption key and you can continue. For incomplete, legacy or mismatched records, stop and reconcile privately. Do not delete the encryption key. This check does not authenticate with Google.

On an existing boot-managed installation run `make kai-sheets-access` to update only the two matching boot policies and then `make kai-boot-start` to render the runtime files. Keep the fixed `KAI_RUNTIME=/run/user/$(id -u)/kai-desktop`. For a manually managed installation use the existing `make kai-render` procedure instead. Recreate the two services using the commands below. If enrollment fails partway, reconcile existing records privately before retrying. Keep the original Composio key available privately until delivery is verified, then remove the redundant local copy if unused by standalone Compose.

### Delivery details

Use the existing [OpenBao delivery contract](homelab.md). The enrollment commands supply these **string fields** automatically. Keep the other required fields. Never put live values in git, chat or a project environment file.

| Workload | Field | Value |
|---|---|---|
| svc-agent-mgmt | `SHEETS_OAUTH` | JSON-encoded web client configuration shown below |
| svc-agent-mgmt | `SHEETS_KEYS` | JSON-encoded map such as `{"v1":"<private Fernet key>"}`. The command generates an independent 32-byte random key encoded as URL-safe base64. |
| svc-agent-mgmt | `COMPOSIO_API_KEY` | Optional project API key for users who explicitly choose Composio. Deliver as a plain string in the private runtime object. |
| svc-mcp-gateway | `SHEETS_ENABLED` | String `true` |

```json
{
  "ClientID": "<web client ID>",
  "ClientSecret": "<web client secret>",
  "Callback": "http://127.0.0.1:8002/mcp-connectors/oauth/sheets/callback",
  "KeyID": "v1"
}
```

The homelab ignores `.env`. Have the private operator deliver the optional project key from a separate record such as `kv/kai/local/svc-agent-mgmt/composio` only to Agent Management. Standalone Compose accepts the same variable name. Do not send this key to Desktop or the MCP gateway.

Have the operator render the existing private runtime files with these changes. In the existing operator shell with KAI_RUNTIME and KAI_SESSION_ISSUER set, use the running stack's queue overlay. From `main`, update only these two services. This briefly interrupts agent and connector requests.

```sh
make build/kai-launch
docker compose --env-file /dev/null -p kai-homelab \
  -f compose.homelab.yaml -f "compose.homelab.${QUEUE_PROVIDER:-rabbitmq}.yaml" \
  up -d --build --no-deps --force-recreate --wait svc-agent-mgmt svc-mcp-gateway
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8002/mcp-connectors/oauth/sheets/callback
```

Expect **400** with no OAuth parameters. **404** means the route is absent. Check the backend build, field names and JSON encoding. A 400 only proves the handler is registered.

### Refresh credentials on an existing boot-managed deployment

If OpenBao enrollment matched but the launcher reports missing `SHEETS_OAUTH`, keep the existing client and encryption key. With both updated images already built, use the private operator shell with the same issuer, queue provider and runtime directory as above.

```sh
make -C /workspace/Projects/kai-iac kai-sheets-access &&
make -C /workspace/Projects/kai-iac kai-boot-start &&
make homelab-sheets-refresh
```

The refresh checks both new mounts for required fields before replacing either service. It reuses the existing images and checks the empty callback afterward. If a field is still missing, stop and check the boot policy update count and restore result. Keep runtime file contents private.

## 4. Read the real cells

In **Agents**, edit a saved agent you manage, attach **Google Sheets**, enable **read_range**, save and open a new chat with it. Other connectors can coexist. The default agent remains unchanged. Paste a real spreadsheet link in a message like this.

> Read A1:B10 on the Budget tab of [your Google Sheets link] and summarize expenses. Tell me if the read fails.

The tool accepts a Google Sheets link or document ID in `sheet`, a rectangle such as `A1:B10` in `range`, and an optional `tab`. Omitting the tab uses the first visible tab regardless of the URL fragment. Each call can read up to 500 cells. Change the link or tab in chat without changing any infrastructure. Disconnect in **Connectors** to stop all agents from using your grant. Detaching the connector stops that agent only.
