package calendar

import (
	"github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent"
	att "github.com/JustKiet/kai-desktop/services/svc-calendar/internal/ent/eventattendee"
)

type attendeePatch struct {
	DisplayName    *string `json:"display_name,omitempty"`
	ResponseStatus *string `json:"response_status,omitempty"`
	IsOptional     *bool   `json:"is_optional,omitempty"`
}

type attendeeCreate struct {
	Email       *string `json:"email"`
	IsOrganizer bool    `json:"is_organizer,omitempty"`
	attendeePatch
}

type attendeeResponse struct {
	ID             string  `json:"id"`
	EventID        string  `json:"event_id"`
	Email          string  `json:"email"`
	DisplayName    *string `json:"display_name"`
	ResponseStatus string  `json:"response_status"`
	IsOrganizer    bool    `json:"is_organizer"`
	IsOptional     bool    `json:"is_optional"`
	UserID         *string `json:"user_id"`
}

func attendeeView(row *ent.EventAttendee) attendeeResponse {
	return attendeeResponse{
		ID: row.ID, EventID: row.EventID, Email: row.Email, DisplayName: row.DisplayName,
		ResponseStatus: row.ResponseStatus, IsOrganizer: row.IsOrganizer, IsOptional: row.IsOptional, UserID: row.UserID,
	}
}

func (op operation) insertAttendees(id string, inputs []attendeeCreate) ([]*ent.EventAttendee, error) {
	if len(inputs) == 0 {
		return []*ent.EventAttendee{}, nil
	}
	bulk := make([]*ent.EventAttendeeCreate, 0, len(inputs))
	for _, attendee := range inputs {
		if attendee.Email == nil {
			return nil, invalid("email is required")
		}
		bulk = append(bulk, op.db.EventAttendee.Create().SetEventID(id).SetEmail(*attendee.Email).
			SetNillableDisplayName(attendee.DisplayName).SetIsOrganizer(attendee.IsOrganizer).
			SetNillableResponseStatus(attendee.ResponseStatus).SetNillableIsOptional(attendee.IsOptional))
	}
	return op.db.EventAttendee.CreateBulk(bulk...).Save(op.ctx)
}

func (op operation) attendees(eventID string) ([]*ent.EventAttendee, error) {
	event, err := op.event(eventID, false)
	if err != nil {
		return nil, err
	}
	return event.QueryAttendees().Order(att.ByID()).All(op.ctx)
}

func (op operation) addAttendees(eventID string, inputs []attendeeCreate) ([]*ent.EventAttendee, error) {
	if _, err := op.event(eventID, false); err != nil {
		return nil, err
	}
	return op.insertAttendees(eventID, inputs)
}

func (op operation) attendee(eventID, attendeeID string) (*ent.EventAttendee, error) {
	event, err := op.event(eventID, false)
	if err != nil {
		return nil, err
	}
	row, err := event.QueryAttendees().Where(att.IDEQ(attendeeID)).Only(op.ctx)
	return find(row, err, "Attendee")
}

func (op operation) updateAttendee(eventID, attendeeID string, patch attendeePatch) (*ent.EventAttendee, error) {
	row, err := op.attendee(eventID, attendeeID)
	if err != nil {
		return nil, err
	}
	return row.Update().SetNillableDisplayName(patch.DisplayName).SetNillableResponseStatus(patch.ResponseStatus).
		SetNillableIsOptional(patch.IsOptional).Save(op.ctx)
}
