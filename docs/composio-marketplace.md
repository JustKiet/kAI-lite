# Composio marketplace in kAI

In **Connectors → Marketplace**, search for an app and choose **Preview** to inspect compatible tools without installing anything. For an app requiring authorization, choose **Connect** to install it and open Composio sign-in. Return to the panel and choose **Check connection**. For public apps, choose **Add app**. The preview of an installed app shows which visible agents have each tool enabled. These permissions are separate from account connection status. Keep the sign-in link private. If the link expires, disconnect the pending attempt and start again. Apps requiring custom provider configuration need that setup in the Composio project first.

Open **Agents**, edit a saved agent, add the app, choose tools and save. A new attachment starts empty. **Select all current tools** selects every installed action, including those hidden by a search filter. Uncheck any exceptions before saving. Future tools require a new grant. Start with one read action and a non-sensitive resource. For example, add **Google Sheets · Composio**, select only **VALUES_GET**, and ask the agent to read a known range. Verify the tool call and returned values. Clear the selection and verify the tool disappears.

Treat each selection as ongoing authorization. Write, send, delete and general-purpose API tools can act without another confirmation. An action with broad parameters may access many resources. Avoid enabling it unless that scope is intended. Only the installing user's requests can use this installation, including on shared agents. Other users can install their own app on a personal agent.

Tool names appear in UPPER_SNAKE_CASE throughout Desktop. This changes only the display. Saved permissions and tool calls use the name each server defines.

## Moving from the built-in Google Sheets connector

kAI no longer has its own Google Sheets connector. **Before upgrading**, open it in Desktop and choose **Disconnect** so kAI revokes its Google access. The upgrade deletes the connector, its stored grants and its agent attachments, and cannot revoke access at Google afterwards. If you have already upgraded, remove kAI's access in your [Google Account connections](https://myaccount.google.com/connections). Then install **Google Sheets** from the marketplace, connect it, and select its tools on each agent that needs them. Composio's tools can write as well as read, and do not have the old connector's 500-cell limit.

## Existing homelab

The private operator runs these commands. If the key is already enrolled, you can skip make kai-composio. Retrying with the same key verifies the existing record without writing. A different key stops enrollment and leaves the stored key unchanged. The homelab ignores .env. Enter the Composio project API key only at the hidden prompt.

```sh
cd /workspace/Projects/kai-iac
make kai-composio &&
make kai-sheets-access &&
make kai-boot-start
```

Rebuild the two services once. This briefly interrupts requests. The issuer and queue below match this workstation.

```sh
cd /workspace/Projects/kai/main
export KAI_RUNTIME="/run/user/$(id -u)/kai-desktop"
export KAI_SESSION_ISSUER="https://auth.kai.localhost:9000"
export QUEUE_PROVIDER=rabbitmq
make build/kai-launch &&
docker compose --env-file /dev/null -p kai-homelab \
  -f compose.homelab.yaml -f compose.homelab.rabbitmq.yaml \
  up -d --build --no-deps --force-recreate --wait --wait-timeout 240 svc-agent-mgmt svc-mcp-gateway
```

Reopen the rebuilt Desktop. A successful catalog search verifies that Agent Management can use the key. Complete the read test above to verify hosted authorization and execution.

## Boundaries

Agent Management calls the [Composio toolkit catalog](https://docs.composio.dev/reference/api-reference/toolkits), creates a [hosted connection link](https://docs.composio.dev/reference/v3/api-reference/tool-router/postToolRouterSessionBySessionIdLink) and stores an encrypted connected-account ID. Composio holds provider credentials and receives the kAI user ID, tool arguments and results. The project key stays in Agent Management. Disconnect deletes the Composio connected account. Remove also drops the local installation and its agent links. Reconnecting restores previously selected tools on the same installation.

The gateway lists only explicitly granted tools. Agent Management checks the signed request, nonce, agent access, installation ownership, tool grant and active account before calling a fixed execution endpoint with the installed tool version. A failed or timed-out write may already have taken effect. Verify its outcome before retrying.

The worker defaults to a maximum of 128 tools per agent across all connectors. Installations snapshot up to 20 pages of 100 actions, with one account per app per kAI user. To pick up new definitions, remove and reinstall the app, then reselect permissions. Custom sign-in domains, local-only toolkits, event triggers and scheduled automations are outside this integration.
