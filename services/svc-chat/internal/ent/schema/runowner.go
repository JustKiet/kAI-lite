package schema

import (
	"entgo.io/ent"
	"entgo.io/ent/schema/field"
	"entgo.io/ent/schema/index"
	"github.com/google/uuid"
)

type RunOwner struct {
	ent.Schema
}

func (RunOwner) Fields() []ent.Field {
	return []ent.Field{
		field.UUID("id", uuid.UUID{}).Immutable(),
		field.String("user_id").NotEmpty().Immutable(),
		field.Time("expires_at").Immutable(),
	}
}

func (RunOwner) Indexes() []ent.Index {
	return []ent.Index{index.Fields("expires_at")}
}
