package schema

import (
	"time"

	"entgo.io/ent"
	"entgo.io/ent/schema/edge"
	"entgo.io/ent/schema/field"
	"github.com/google/uuid"
)

func id() ent.Field {
	return field.String("id").MaxLen(36).DefaultFunc(uuid.NewString).Immutable()
}

func timestamps() []ent.Field {
	return []ent.Field{
		field.Time("created_at").Default(time.Now).Immutable(),
		field.Time("updated_at").Default(time.Now).UpdateDefault(time.Now),
	}
}

type ProviderAccount struct{ ent.Schema }

func (ProviderAccount) Fields() []ent.Field {
	return append([]ent.Field{
		id(),
		field.String("user_id").MaxLen(36).Immutable(),
		field.String("provider").MaxLen(20).Immutable(),
		field.String("provider_account_id").MaxLen(255).Immutable(),
		field.String("account_email").MaxLen(255),
		field.Bytes("access_token_encrypted").Sensitive(),
		field.Bytes("refresh_token_encrypted").Optional().Sensitive(),
		field.Time("token_expires_at").Optional().Nillable(),
		field.JSON("scopes", []string{}).Optional(),
		field.Bool("is_active").Default(true),
		field.String("last_error").Optional().Nillable(),
	}, timestamps()...)
}

func (ProviderAccount) Edges() []ent.Edge {
	return []ent.Edge{edge.To("calendars", Calendar.Type)}
}

type Calendar struct{ ent.Schema }

func (Calendar) Fields() []ent.Field {
	return append([]ent.Field{
		id(),
		field.String("account_id").MaxLen(36).Immutable(),
		field.String("external_id").MaxLen(500).Optional().Nillable(),
		field.String("name").MaxLen(255),
		field.String("description").Optional().Nillable(),
		field.String("color").MaxLen(10).Optional().Nillable(),
		field.String("timezone").MaxLen(50).Default("UTC"),
		field.String("access_role").MaxLen(20).Default("owner"),
		field.Bool("is_primary").Default(false),
		field.Bool("is_visible").Default(true),
		field.Time("last_synced_at").Optional().Nillable(),
		field.String("sync_status").MaxLen(20).Default("idle"),
	}, timestamps()...)
}

func (Calendar) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("account", ProviderAccount.Type).Ref("calendars").Field("account_id").Required().Unique().Immutable(),
		edge.To("events", CalendarEvent.Type),
	}
}

type CalendarEvent struct{ ent.Schema }

func (CalendarEvent) Fields() []ent.Field {
	return append([]ent.Field{
		id(),
		field.String("calendar_id").MaxLen(36).Immutable(),
		field.String("external_id").MaxLen(500).Optional().Nillable(),
		field.String("title").MaxLen(500),
		field.String("description").Optional().Nillable(),
		field.String("location").Optional().Nillable(),
		field.String("status").MaxLen(20).Default("confirmed"),
		field.Time("start_time"),
		field.Time("end_time"),
		field.String("start_timezone").MaxLen(50).Default("UTC"),
		field.String("end_timezone").MaxLen(50).Default("UTC"),
		field.Bool("is_all_day").Default(false),
		field.String("organizer_email").MaxLen(255).Optional().Nillable(),
		field.String("organizer_name").MaxLen(255).Optional().Nillable(),
		field.String("conference_provider").MaxLen(50).Optional().Nillable(),
		field.String("conference_join_url").Optional().Nillable(),
		field.String("conference_id").MaxLen(255).Optional().Nillable(),
		field.String("conference_passcode").MaxLen(100).Optional().Nillable(),
		field.String("recurrence_rule").Optional().Nillable(),
		field.String("recurrence_master_id").MaxLen(36).Optional().Nillable(),
		field.Time("recurrence_original_start").Optional().Nillable(),
		field.String("color").MaxLen(20).Optional().Nillable(),
		field.Bool("is_deleted").Default(false),
	}, timestamps()...)
}

func (CalendarEvent) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("calendar", Calendar.Type).Ref("events").Field("calendar_id").Required().Unique().Immutable(),
		edge.To("modified_instances", CalendarEvent.Type),
		edge.From("master", CalendarEvent.Type).Ref("modified_instances").Field("recurrence_master_id").Unique(),
		edge.To("attendees", EventAttendee.Type),
		edge.To("exceptions", RecurrenceException.Type),
	}
}

type EventAttendee struct{ ent.Schema }

func (EventAttendee) Fields() []ent.Field {
	return []ent.Field{
		id(),
		field.String("event_id").MaxLen(36).Immutable(),
		field.String("email").MaxLen(255),
		field.String("display_name").MaxLen(255).Optional().Nillable(),
		field.String("response_status").MaxLen(20).Default("needs_action"),
		field.Bool("is_organizer").Default(false),
		field.Bool("is_optional").Default(false),
		field.String("user_id").MaxLen(36).Optional().Nillable(),
	}
}

func (EventAttendee) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("event", CalendarEvent.Type).Ref("attendees").Field("event_id").Required().Unique().Immutable(),
	}
}

type RecurrenceException struct{ ent.Schema }

func (RecurrenceException) Fields() []ent.Field {
	return []ent.Field{
		id(),
		field.String("master_event_id").MaxLen(36),
		field.Time("original_start").Immutable(),
	}
}

func (RecurrenceException) Edges() []ent.Edge {
	return []ent.Edge{
		edge.From("master", CalendarEvent.Type).Ref("exceptions").Field("master_event_id").Required().Unique(),
	}
}
