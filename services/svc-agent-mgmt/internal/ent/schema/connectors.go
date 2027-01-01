package schema

import (
	"encoding/json"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	es "entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
)

type MCPConnector struct{ ent.Schema }
type AgentMCPConnector struct{ ent.Schema }
type MCPCredential struct{ ent.Schema }
type MCPOAuthClient struct{ ent.Schema }
type OAuthFlow struct{ ent.Schema }

type MCPTool struct {
	Public      bool   `json:"no_auth,omitempty"`
	Remote      string `json:"remote,omitempty"`
	Version     string `json:"version,omitempty"`
	Name        string `json:"name"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	InputSchema any    `json:"input_schema"`
}

func (MCPConnector) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("owner_user_id"),
		field.String("name"),
		field.String("slug"),
		field.String("description").Optional().Nillable(),
		field.String("url"),
		field.String("transport"),
		field.String("auth_type"),
		field.String("header_name").Optional().Nillable(),
		field.String("header_prefix").Optional().Nillable(),
		field.Strings("oauth_scopes").Optional(),
		field.Bool("is_builtin").Default(false),
		field.String("builtin_key").Optional().Nillable(),
		field.String("organization_id").Optional().Nillable(),
		field.String("group_id").Optional().Nillable(),
		field.String("visibility"),
		field.JSON("tools_cache", []MCPTool{}).Optional(),
		field.Time("tools_fetched_at").Optional().Nillable(),
		field.Time("created_at"),
		field.Time("updated_at"),
	}
}

func (MCPConnector) Edges() []ent.Edge {
	return []ent.Edge{edge.From("agents", AgentConfig.Type).Ref("connectors")}
}

func (MCPConnector) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "mcp_connectors"}}
}

func (AgentMCPConnector) Fields() []ent.Field {
	return []ent.Field{
		field.String("agent_config_id"),
		field.String("mcp_connector_id"),
		field.Strings("enabled_tools").Optional(),
		field.Time("created_at"),
	}
}

func (AgentMCPConnector) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("agent", AgentConfig.Type).Unique().Required().Field("agent_config_id"),
		edge.To("connector", MCPConnector.Type).Unique().Required().Field("mcp_connector_id"),
	}
}

func (AgentMCPConnector) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "agent_mcp_connectors"}, field.ID("agent_config_id", "mcp_connector_id")}
}

func (MCPCredential) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("mcp_connector_id"),
		field.String("user_id"),
		field.Bytes("secret_encrypted").Optional().Sensitive(),
		field.Bytes("access_token_encrypted").Optional().Sensitive(),
		field.Bytes("refresh_token_encrypted").Optional().Sensitive(),
		field.Time("token_expires_at").Optional().Nillable(),
		field.Strings("granted_scopes").Optional(),
		field.Bool("is_active").Default(true),
		field.String("status").Default("unknown"),
		field.String("key_id").Default("v1"),
		field.Time("last_used_at").Optional().Nillable(),
		field.String("last_error").Optional().Nillable(),
		field.Time("last_checked_at").Optional().Nillable(),
		field.String("secret_hint").Optional().Nillable(),
		field.Time("created_at"),
		field.Time("updated_at"),
	}
}

func (MCPCredential) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "mcp_credentials"}}
}

func (MCPOAuthClient) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("mcp_connector_id"),
		field.String("issuer"),
		field.String("authorization_endpoint"),
		field.String("token_endpoint"),
		field.String("registration_endpoint").Optional().Nillable(),
		field.String("client_id"),
		field.Bytes("client_secret_encrypted").Optional().Sensitive(),
		field.Strings("scopes_supported").Optional(),
		field.JSON("server_metadata", json.RawMessage{}).Optional(),
		field.Time("created_at"),
		field.Time("updated_at"),
	}
}

func (MCPOAuthClient) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "mcp_oauth_clients"}}
}

func (OAuthFlow) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("state"),
		field.String("connector_id"),
		field.Time("expires_at"),
		field.JSON("flow", json.RawMessage{}),
	}
}

func (OAuthFlow) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "agent_oauth_flows"}}
}
