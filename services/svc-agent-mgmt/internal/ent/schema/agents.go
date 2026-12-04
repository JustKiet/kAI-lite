package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	es "entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
)

type AgentConfig struct{ ent.Schema }
type Skill struct{ ent.Schema }
type AgentSkill struct{ ent.Schema }

func (AgentConfig) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("user_id"),
		field.String("name"),
		field.String("description").Optional().Nillable(),
		field.String("system_prompt").Optional().Nillable(),
		field.Float("temperature").Optional().Nillable(),
		field.Int32("max_tokens").Optional().Nillable(),
		field.String("reasoning_effort").Optional().Nillable(),
		field.String("model_name"),
		field.Strings("enabled_builtin_tools").Optional(),
		field.String("visibility"),
		field.String("organization_id").Optional().Nillable(),
		field.String("group_id").Optional().Nillable(),
		field.Bool("hidden_from_members").Default(false),
		field.Time("created_at"),
		field.Time("updated_at"),
	}
}

func (AgentConfig) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("skills", Skill.Type).Through("skill_links", AgentSkill.Type),
		edge.To("connectors", MCPConnector.Type).Through("connector_links", AgentMCPConnector.Type),
	}
}

func (Skill) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("user_id"),
		field.String("name"),
		field.String("display_name"),
		field.String("description"),
		field.String("blob_prefix"),
		field.Strings("allowed_tools").Optional(),
		field.String("source_type"),
		field.Int64("size_bytes"),
		field.String("visibility"),
		field.String("organization_id").Optional().Nillable(),
		field.String("group_id").Optional().Nillable(),
		field.Bool("hidden_from_members").Default(false),
		field.Time("created_at"),
		field.Time("updated_at"),
	}
}

func (Skill) Edges() []ent.Edge {
	return []ent.Edge{edge.From("agents", AgentConfig.Type).Ref("skills")}
}

func (AgentSkill) Fields() []ent.Field {
	return []ent.Field{
		field.String("agent_config_id"),
		field.String("skill_id"),
		field.Time("enabled_at"),
	}
}

func (AgentSkill) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("agent", AgentConfig.Type).Unique().Required().Field("agent_config_id"),
		edge.To("skill", Skill.Type).Unique().Required().Field("skill_id"),
	}
}

func (AgentSkill) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "agent_skills"}, field.ID("agent_config_id", "skill_id")}
}
