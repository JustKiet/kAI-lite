"""Failures the user is meant to read.

Any other exception in a run is reported to the user as one fixed message
(see `AgentWorker`) and logged in full: exception text can carry internal
hosts, ids or provider responses, and the reply's error is shown on screen
and kept in the checkpoint log.
"""


class UserFacingError(Exception):
    """A failure whose message is written for the user and is shown as is.

    The desktop app sorts a turn's error by its text (chat model/errors.ts),
    so a message here should keep the wording that rule expects, e.g. "not
    available to you" for an agent the user cannot use.
    """
