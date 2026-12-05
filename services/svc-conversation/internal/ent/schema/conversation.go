package schema

import (
	"encoding/json"
	"time"

	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	"entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
)

type ProjectFolder struct{ ent.Schema }

func (ProjectFolder) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").MaxLen(36),
		field.String("name"),
		field.String("user_id").MaxLen(36),
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("updated_at").Default(time.Now).UpdateDefault(time.Now),
	}
}

func (ProjectFolder) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "project_folders"}}
}

type Conversation struct{ ent.Schema }

func (Conversation) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").MaxLen(36),
		field.String("user_id").MaxLen(36),
		field.String("project_id").MaxLen(36).Optional().Nillable(),
		field.String("title").Optional().Nillable(),
		field.String("sandbox_id").Optional().Nillable().Unique(),
		field.JSON("metadata_json", map[string]json.RawMessage{}).Optional(),
		field.Int("next_turn_seq").Default(1),
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("updated_at").Default(time.Now).UpdateDefault(time.Now),
	}
}

func (Conversation) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "conversations"}}
}

type BlobMetadata struct{ ent.Schema }

func (BlobMetadata) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").MaxLen(36),
		field.String("blob_name").Unique(),
		field.String("user_id").MaxLen(36),
		field.String("original_filename"),
		field.String("content_type").MaxLen(100).Optional().Nillable(),
		field.Int("size").Default(0),
		field.String("access_level").MaxLen(20).Default("private"),
		field.String("status").MaxLen(20).Default("ACTIVE"),
		field.String("description").Optional().Nillable(),
		field.JSON("tags", []string{}).Optional(),
		field.JSON("shared_with_user_ids", []string{}).Optional(),
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("updated_at").Default(time.Now).UpdateDefault(time.Now),
	}
}

func (BlobMetadata) Annotations() []schema.Annotation {
	return []schema.Annotation{entsql.Annotation{Table: "blob_metadata"}}
}
