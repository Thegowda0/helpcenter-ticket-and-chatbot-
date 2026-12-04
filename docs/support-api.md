# Support API

All support endpoints require an opaque support session in the Authorization header:

`Authorization: Bearer <session-token>`

## Conversation history

`GET /v1/conversations/{conversationId}/messages?after=0&limit=50`

Returns messages in ascending committed sequence order. The `after` cursor is an integer sequence, not a message row ID or timestamp. Page size is capped at 100. Customers and ordinary participants receive public messages only. Assigned agents may read internal messages for their assigned ticket; supervisors and admins may read internal messages across conversations.

## Read receipts

`POST /v1/conversations/{conversationId}/read`

JSON body: `{"throughSequence": 42}`

The caller must be an active conversation participant, assigned agent, or elevated supervisor/admin with access. The stored cursor is monotonic and cannot exceed the committed conversation sequence.

## Assignment

`POST /v1/tickets/{ticketId}/assignment`

Supervisor/admin only. JSON body: `{"agentPrincipalId":"...","assignmentType":"manual"}`

Assignment validates that the target is an active support agent. Assignment history, audit and outbox event are written with the ticket update.

These routes are an initial operational API slice, not the complete customer/agent API. Message sending, ticket lists, status transitions, customer profiles, presence and admin settings remain in development.
