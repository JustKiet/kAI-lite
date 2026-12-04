package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/dialect/entsql"
	es "entgo.io/ent/schema"
	"entgo.io/ent/schema/field"
)

type BlobDelete struct{ ent.Schema }
type SkillUpload struct{ ent.Schema }

func (BlobDelete) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("object_key"),
		field.Bool("is_prefix"),
		field.Time("delete_after"),
	}
}

func (BlobDelete) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "agent_blob_deletes"}}
}

func (SkillUpload) Fields() []ent.Field {
	return []ent.Field{
		field.String("id").StorageKey("object_key"),
		field.Bool("confirmed").Default(false),
	}
}

func (SkillUpload) Annotations() []es.Annotation {
	return []es.Annotation{entsql.Annotation{Table: "agent_skill_uploads"}}
}
