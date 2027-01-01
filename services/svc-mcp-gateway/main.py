import os

import uvicorn

from calendar_tools import CalendarClient, calendar_tools
from exa import exa_tools
from gateway import AgentManagement, HostedConnector, acting_user, create_app
from identity import Identity
from knowledge import KnowledgePort, knowledge_tools
from knowledge_client import KnowledgeClient
from outbound import OutboundPolicy
from sheets import sheets_connector


def application(knowledge: KnowledgePort | None = None):
    platform_key = os.environ["INTERNAL_SIGNING_KEY"]
    gateway_key = os.environ["MCP_GATEWAY_SIGNING_KEY"]
    if platform_key == gateway_key:
        raise ValueError("MCP_GATEWAY_SIGNING_KEY must be independent of INTERNAL_SIGNING_KEY")
    platform, gateway = Identity(platform_key), Identity(gateway_key)
    management = AgentManagement(os.getenv("AGENT_SERVICE_URL", "http://svc-agent-mgmt:8002"), gateway)
    policy = OutboundPolicy(os.getenv("MCP_INTERNAL_HOST_ALLOWLIST", ""))
    hosted = {}
    if os.getenv("SHEETS_ENABLED") == "true":
        hosted["sheets"] = sheets_connector(management)
    if calendar_url := os.getenv("CALENDAR_SERVICE_URL"):
        hosted["calendar"] = HostedConnector("Calendar", "Calendar events, attendees and recurrence.",
                                              calendar_tools(CalendarClient(calendar_url, gateway), acting_user))
    if exa_key := os.getenv("EXA_API_KEY"):
        hosted["exa"] = HostedConnector("Web Search (EXA)", "Web search using EXA with source URLs.", exa_tools(exa_key))
    if knowledge is None and (knowledge_url := os.getenv("KNOWLEDGE_SERVICE_URL")):
        knowledge = KnowledgeClient(knowledge_url, platform)
    if knowledge is not None:
        hosted["documents"] = HostedConnector("Documents", "Search and read the knowledge base.",
                                               knowledge_tools(knowledge, acting_user))
    return create_app(management, platform, gateway, policy, hosted)


if __name__ == "__main__":
    uvicorn.run("main:application", factory=True, host="0.0.0.0", port=8006)
