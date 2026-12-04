# Support API

All support endpoints require an opaque support session in the Authorization header:

`Authorization: Bearer <session-token>`

## Conversation history

`GET /v1/conversations/{conversationId}/messages?after=0&limit=50`

Returns messages in ascending committed sequence order. The `after` cursor is an integer sequence, not a message row ID or timestamp. Page size is capped at 100. Customers and ordinary participants receive public messages only. Assigned agents may read internal messages for their assigned ticket; supervisors and admins may read internal messages across conversations.

## Send a message

`POST /v1/conversations/{conversationId}/messages`

JSON body:

```json
{
  "content": "The order has not arrived.",
  "clientMessageId": "client-generated-unique-id"
}
```

The `Idempotency-Key` header may be used instead of `clientMessageId`. The server derives sender identity from the authenticated session and derives the ticket relationship from D1; clients cannot select a sender, ticket, or visibility. Customer messages are public and restricted to the customer's own conversation. Agents may reply only to human tickets they are assigned to, unless they have supervisor/admin privileges. Staff may create an internal note by setting `messageKind` to `internal_note`; customers cannot. Message rows and their outbox events are committed atomically, and retries with the same client message ID return the original message.

## Read receipts

`POST /v1/conversations/{conversationId}/read`

JSON body: `{"throughSequence": 42}`

The caller must be an active conversation participant. The stored cursor is monotonic and cannot exceed the committed conversation sequence. Elevated supervisors/admins can inspect conversations but cannot advance a read cursor unless they are participants.

## Assignment

`POST /v1/tickets/{ticketId}/assignment`

Supervisor/admin only. JSON body: `{"agentPrincipalId":"...","assignmentType":"manual"}`

Assignment validates that the target is an active support agent. Assignment history, conversation participation, audit and outbox event are written in the same D1 batch. The previously assigned agent's participation is ended on transfer; separately joined supervisors retain their participation.

This is still an initial operational API slice. Ticket lists, status transitions, customer profiles, presence and admin settings remain in development.
