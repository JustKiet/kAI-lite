package calendar

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"time"

	auth "github.com/JustKiet/kai-desktop/libs/platform-auth"
	"github.com/gin-gonic/gin"
)

type empty struct{}

type setupInput struct {
	Timezone string `json:"timezone"`
}

type followingInput struct {
	SplitAt string `json:"split_at"`
}

type calendarList struct {
	Calendars []calendarResponse `json:"calendars"`
}

type accountList struct {
	Accounts []accountResponse `json:"accounts"`
}

type attendeeList struct {
	Attendees []attendeeResponse `json:"attendees"`
}

type eventList[T any] struct {
	Events []T `json:"events"`
	Total  int `json:"total"`
}

func (s *Service) Handler(authenticator auth.Authenticator, origins []string, gateway *auth.ServiceIdentity) http.Handler {
	router := gin.New()
	router.Use(gin.CustomRecovery(func(c *gin.Context, _ any) {
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"detail": "Calendar service request failed"})
	}))
	router.Use(func(c *gin.Context) {
		ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
		defer cancel()
		c.Request = c.Request.WithContext(ctx)
		c.Next()
	})
	_ = router.SetTrustedProxies(nil)
	router.GET("/health", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "calendar-service"}) })
	if gateway != nil {
		service := auth.Authenticator{Identity: gateway}
		internal := router.Group("/internal/calendar", func(c *gin.Context) {
			claims, err := service.Service(c.Request)
			if err != nil || claims.Service != "svc-mcp-gateway" || claims.UserID == nil {
				c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"detail": "A valid MCP gateway identity is required"})
				return
			}
			c.Header("Cache-Control", "no-store")
			c.Set(principalKey, auth.Principal{PrincipalRecord: auth.PrincipalRecord{UserID: *claims.UserID}})
		})
		s.registerServiceREST(internal)
	}

	routes := router.Group("/calendar", cors(origins), func(c *gin.Context) {
		principal, err := authenticator.Principal(c.Request)
		if err != nil {
			problem := s.problem(c.Request.Context(), err)
			c.AbortWithStatusJSON(problem.status, gin.H{"detail": problem.message})
			return
		}
		c.Set(principalKey, principal)
		c.Next()
	})
	routes.OPTIONS("/*path", func(c *gin.Context) { c.Status(http.StatusNoContent) })
	s.registerREST(routes)
	return router
}

const principalKey = "calendar.principal"

func cors(origins []string) gin.HandlerFunc {
	return func(c *gin.Context) {
		origin := c.Request.Header.Get("Origin")
		if origin != "" {
			c.Writer.Header().Add("Vary", "Origin")
		}
		if origin != "" && slices.Contains(origins, origin) {
			c.Header("Access-Control-Allow-Origin", origin)
			c.Header("Access-Control-Allow-Credentials", "true")
			c.Header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS")
			c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type")
			if c.Request.Method == http.MethodOptions {
				c.AbortWithStatus(http.StatusNoContent)
				return
			}
		}
		c.Next()
	}
}

func route[I, O any](s *Service, group *gin.RouterGroup, method, path string, status int, action func(operation, *gin.Context, I) (O, error)) {
	group.Handle(method, path, func(c *gin.Context) {
		ctx := c.Request.Context()
		p := c.MustGet(principalKey).(auth.Principal)
		fail := func(err error) {
			problem := s.problem(ctx, err)
			c.JSON(problem.status, gin.H{"detail": problem.message})
		}
		var input I
		if method == http.MethodPost || method == http.MethodPatch {
			reader := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 2<<20))
			err := reader.Decode(&input)
			optionalBody := path == "/setup" && errors.Is(err, io.EOF)
			if !optionalBody && (err != nil || !errors.Is(reader.Decode(new(any)), io.EOF)) {
				fail(invalid("Invalid request body"))
				return
			}
		}
		output, err := run(ctx, s, p.UserID, choose(p.Email, ""), method != http.MethodGet, func(op operation) (O, error) {
			return action(op, c, input)
		})
		if err != nil {
			fail(err)
		} else if status == http.StatusNoContent {
			c.Status(status)
		} else {
			c.JSON(status, output)
		}
	})
}

func queryWindow(c *gin.Context) (timeWindow, error) {
	var start, end *string
	if value, exists := c.GetQuery("start_after"); exists {
		start = &value
	}
	if value, exists := c.GetQuery("end_before"); exists {
		end = &value
	}
	return parseWindow(start, end)
}

func (s *Service) registerREST(routes *gin.RouterGroup) {
	route(s, routes, http.MethodPost, "/setup", http.StatusOK, func(op operation, _ *gin.Context, input setupInput) (calendarList, error) {
		rows, err := op.setup(input.Timezone)
		return calendarList{records(rows, calendarView)}, err
	})

	route(s, routes, http.MethodGet, "/accounts", http.StatusOK, func(op operation, _ *gin.Context, _ empty) (accountList, error) {
		rows, err := op.accounts()
		return accountList{records(rows, accountView)}, err
	})
	route(s, routes, http.MethodPost, "/accounts", http.StatusCreated, func(op operation, _ *gin.Context, input accountCreate) (accountResponse, error) {
		row, err := op.createAccount(input)
		return viewResult(row, err, accountView)
	})
	route(s, routes, http.MethodGet, "/accounts/:id", http.StatusOK, func(op operation, c *gin.Context, _ empty) (accountResponse, error) {
		row, err := op.account(c.Param("id"))
		return viewResult(row, err, accountView)
	})
	route(s, routes, http.MethodPatch, "/accounts/:id", http.StatusOK, func(op operation, c *gin.Context, input accountPatch) (accountResponse, error) {
		row, err := op.updateAccount(c.Param("id"), input)
		return viewResult(row, err, accountView)
	})
	route(s, routes, http.MethodDelete, "/accounts/:id", http.StatusNoContent, func(op operation, c *gin.Context, _ empty) (empty, error) {
		row, err := op.account(c.Param("id"))
		if err != nil {
			return empty{}, err
		}
		return empty{}, op.db.ProviderAccount.DeleteOne(row).Exec(op.ctx)
	})

	route(s, routes, http.MethodGet, "/calendars", http.StatusOK, listCalendars)
	route(s, routes, http.MethodPost, "/calendars", http.StatusCreated, func(op operation, _ *gin.Context, input calendarCreate) (calendarResponse, error) {
		row, err := op.createCalendar(input)
		return viewResult(row, err, calendarView)
	})
	route(s, routes, http.MethodGet, "/calendars/:id", http.StatusOK, func(op operation, c *gin.Context, _ empty) (calendarResponse, error) {
		row, err := op.calendar(c.Param("id"))
		return viewResult(row, err, calendarView)
	})
	route(s, routes, http.MethodPatch, "/calendars/:id", http.StatusOK, func(op operation, c *gin.Context, input calendarPatch) (calendarResponse, error) {
		row, err := op.updateCalendar(c.Param("id"), input)
		return viewResult(row, err, calendarView)
	})
	route(s, routes, http.MethodDelete, "/calendars/:id", http.StatusNoContent, func(op operation, c *gin.Context, _ empty) (empty, error) {
		row, err := op.calendar(c.Param("id"))
		if err != nil {
			return empty{}, err
		}
		return empty{}, op.db.Calendar.DeleteOne(row).Exec(op.ctx)
	})

	s.registerEventREST(routes)
}

func listCalendars(op operation, c *gin.Context, _ empty) (calendarList, error) {
	rows, err := op.calendars(c.Query("account_id"))
	return calendarList{records(rows, calendarView)}, err
}

func (s *Service) registerEventREST(routes *gin.RouterGroup) {
	route(s, routes, http.MethodGet, "/events/unified", http.StatusOK, func(op operation, c *gin.Context, _ empty) (eventList[occurrenceView], error) {
		window, err := queryWindow(c)
		if err != nil {
			return eventList[occurrenceView]{}, err
		}
		rows, err := op.unified(window)
		return eventList[occurrenceView]{rows, len(rows)}, err
	})
	route(s, routes, http.MethodGet, "/events", http.StatusOK, func(op operation, c *gin.Context, _ empty) (eventList[eventResponse], error) {
		id := c.Query("calendar_id")
		if id == "" {
			return eventList[eventResponse]{}, invalid("calendar_id is required")
		}
		window, err := queryWindow(c)
		if err != nil {
			return eventList[eventResponse]{}, err
		}
		rows, err := op.events(id, window)
		return eventList[eventResponse]{records(rows, eventView), len(rows)}, err
	})
	route(s, routes, http.MethodPost, "/events", http.StatusCreated, func(op operation, _ *gin.Context, input eventCreate) (eventResponse, error) {
		row, err := op.createEvent(input)
		return viewResult(row, err, eventView)
	})
	route(s, routes, http.MethodGet, "/events/:id", http.StatusOK, func(op operation, c *gin.Context, _ empty) (eventResponse, error) {
		row, err := op.event(c.Param("id"), true)
		return viewResult(row, err, eventView)
	})
	route(s, routes, http.MethodPatch, "/events/:id", http.StatusOK, func(op operation, c *gin.Context, input eventPatch) (eventResponse, error) {
		row, err := op.updateEvent(c.Param("id"), input)
		return viewResult(row, err, eventView)
	})
	route(s, routes, http.MethodDelete, "/events/:id", http.StatusNoContent, func(op operation, c *gin.Context, _ empty) (empty, error) {
		_, err := op.deleteEvent(c.Param("id"))
		return empty{}, err
	})

	route(s, routes, http.MethodGet, "/events/:id/attendees", http.StatusOK, func(op operation, c *gin.Context, _ empty) (attendeeList, error) {
		rows, err := op.attendees(c.Param("id"))
		return attendeeList{records(rows, attendeeView)}, err
	})
	route(s, routes, http.MethodPost, "/events/:id/attendees", http.StatusCreated, func(op operation, c *gin.Context, input []attendeeCreate) (attendeeList, error) {
		if input == nil {
			return attendeeList{}, invalid("An array of attendees is required")
		}
		rows, err := op.addAttendees(c.Param("id"), input)
		return attendeeList{records(rows, attendeeView)}, err
	})
	route(s, routes, http.MethodPatch, "/events/:id/attendees/:attendee", http.StatusOK, func(op operation, c *gin.Context, input attendeePatch) (attendeeResponse, error) {
		row, err := op.updateAttendee(c.Param("id"), c.Param("attendee"), input)
		return viewResult(row, err, attendeeView)
	})
	route(s, routes, http.MethodDelete, "/events/:id/attendees/:attendee", http.StatusNoContent, func(op operation, c *gin.Context, _ empty) (empty, error) {
		row, err := op.attendee(c.Param("id"), c.Param("attendee"))
		if err != nil {
			return empty{}, err
		}
		return empty{}, op.db.EventAttendee.DeleteOne(row).Exec(op.ctx)
	})

	route(s, routes, http.MethodPost, "/events/:id/cancel-instance", http.StatusNoContent, func(op operation, c *gin.Context, input cancelInput) (empty, error) {
		_, err := op.cancelInstance(c.Param("id"), input)
		return empty{}, err
	})
	route(s, routes, http.MethodPost, "/events/:id/modify-instance", http.StatusCreated, func(op operation, c *gin.Context, input modifyInput) (eventResponse, error) {
		row, err := op.modifyInstance(c.Param("id"), input)
		return viewResult(row, err, eventView)
	})
	route(s, routes, http.MethodPost, "/events/:id/split-series", http.StatusCreated, func(op operation, c *gin.Context, input splitInput) (eventResponse, error) {
		row, err := op.splitSeries(c.Param("id"), input)
		return viewResult(row, err, eventView)
	})
	route(s, routes, http.MethodPost, "/events/:id/delete-this-and-following", http.StatusNoContent, func(op operation, c *gin.Context, input followingInput) (empty, error) {
		_, err := op.deleteFollowing(c.Param("id"), input.SplitAt)
		return empty{}, err
	})
}

func viewResult[T, V any](value T, err error, view func(T) V) (V, error) {
	if err != nil {
		var zero V
		return zero, err
	}
	return view(value), nil
}
