package schema

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/dialect"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"github.com/lib/pq"
)

type User struct{ ent.Schema }

func (User) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("subject").Unique(),
		field.String("username"),
		field.String("email").Optional().Nillable(),
		field.String("full_name").Optional().Nillable(),
		field.Time("date_of_birth").SchemaType(map[string]string{dialect.Postgres: "date"}).Optional().Nillable(),
		field.Time("created_at").Default(time.Now).Immutable(),
	}
}

type Organization struct{ ent.Schema }

func (Organization) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.Bool("singleton").Default(true),
		field.String("name"),
		field.String("slug").Unique(),
	}
}

type OrgMembership struct{ ent.Schema }

func (OrgMembership) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("user_id"),
		field.String("organization_id"),
		field.String("role"),
		field.String("source"),
		field.String("status").Default("active"),
		field.Time("deactivated_at").Optional().Nillable(),
		field.String("deactivated_by").Optional().Nillable(),
	}
}

func (OrgMembership) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("groups", Group.Type).Through("group_memberships", GroupMembership.Type),
		edge.To("excluded_groups", Group.Type).Through("group_exclusions", GroupExclusion.Type),
	}
}

type Group struct{ ent.Schema }

func (Group) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("organization_id"),
		field.String("parent_group_id").Optional().Nillable(),
		field.String("name"),
		field.String("description").Optional().Nillable(),
		field.String("created_by").Optional().Nillable(),
	}
}

func (Group) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("org_members", OrgMembership.Type).Ref("groups"),
		edge.From("excluded_org_members", OrgMembership.Type).Ref("excluded_groups"),
	}
}

type GroupMembership struct{ ent.Schema }

func (GroupMembership) Annotations() []schema.Annotation {
	return []schema.Annotation{field.ID("user_id", "group_id")}
}

func (GroupMembership) Fields() []ent.Field {
	return []ent.Field{
		field.String("user_id"),
		field.String("group_id"),
		field.String("role"),
		field.String("source"),
	}
}

func (GroupMembership) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("member", OrgMembership.Type).Field("user_id").Unique().Required(),
		edge.To("group", Group.Type).Field("group_id").Unique().Required(),
	}
}

type GroupExclusion struct{ ent.Schema }

func (GroupExclusion) Annotations() []schema.Annotation {
	return []schema.Annotation{field.ID("user_id", "group_id")}
}

func (GroupExclusion) Fields() []ent.Field {
	return []ent.Field{
		field.String("user_id"),
		field.String("group_id"),
		field.String("excluded_by").Optional().Nillable(),
	}
}

func (GroupExclusion) Edges() []ent.Edge {
	return []ent.Edge{
		edge.To("member", OrgMembership.Type).Field("user_id").Unique().Required(),
		edge.To("group", Group.Type).Field("group_id").Unique().Required(),
	}
}

type Invitation struct{ ent.Schema }

func (Invitation) Fields() []ent.Field {
	return []ent.Field{
		field.String("id"),
		field.String("organization_id"),
		field.String("email"),
		field.String("role"),
		field.Other("group_ids", pq.StringArray{}).SchemaType(map[string]string{dialect.Postgres: "text[]"}),
		field.String("invited_by").Optional().Nillable(),
		field.String("account_subject").Optional().Nillable(),
		field.String("status").Default("pending"),
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("accepted_at").Optional().Nillable(),
		field.String("accepted_user_id").Optional().Nillable(),
		field.Time("revoked_at").Optional().Nillable(),
	}
}

type UserSettings struct{ ent.Schema }

func (UserSettings) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "user_settings"}}
}

func (UserSettings) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("user_id"),
		field.String("locale").Optional().Nillable(),
		field.Int32("week_start").Optional().Nillable(),
		field.String("hour_cycle").Optional().Nillable(),
	}
}

type Preferences struct{ ent.Schema }

func (Preferences) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "preferences"}}
}

func (Preferences) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("user_id"),
		field.String("timezone").Optional().Nillable(),
		field.String("country").Optional().Nillable(),
		field.String("region").Optional().Nillable(),
		field.String("city").Optional().Nillable(),
		field.String("consent_version"),
		field.Time("consent_granted_at").Default(time.Now),
		field.JSON("consent_categories", map[string]bool{}),
		field.String("data_source"),
	}
}

type ConsentLog struct{ ent.Schema }

func (ConsentLog) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "consent_log"}}
}

func (ConsentLog) Fields() []ent.Field {
	return []ent.Field{
		field.Int64("id"),
		field.String("user_id"),
		field.String("action"),
		field.String("version"),
		field.JSON("categories", map[string]bool{}),
		field.String("ip_hash").Optional().Nillable(),
		field.String("user_agent").Optional().Nillable(),
		field.Time("created_at").Default(time.Now).Immutable(),
	}
}
