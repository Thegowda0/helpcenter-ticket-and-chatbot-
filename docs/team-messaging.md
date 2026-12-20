# HelpCenter Team messaging

The Team workspace at `/agent/team.html` is internal staff communication. It is separate from:
- customer email in HelpCenter Mail at `/agent/email.html`;
- customer tickets and live chats in the Support workspace at `/agent.html`.

Team data is stored only in `support_team_*` tables. Messages do not enter customer transcripts, customer email or ticket history.

## Included workflows

- Start a one-to-one direct message with another active staff member. A pair has one reusable direct conversation.
- Create a named group space and select colleagues to add.
- Send messages with client idempotency keys, reply-to references and explicit @mention targets.
- Edit or soft-delete your own messages within 15 minutes of sending; apply or remove supported emoji reactions on messages you can read.
- Open recent message history and search conversations by group name or colleague.
- See member-specific unread counts and mentions, and mark a conversation read.
- Add or remove group members according to group ownership/moderator permissions. Supervisors and administrators can administer membership.
- Receive staff notifications for new Team messages; notification payloads contain identifiers and routing metadata, not message bodies.

## Access rules

Every API requires a valid HelpCenter staff session and an active agent, supervisor or administrator role. A staff member must be an active member of a conversation to read its details or messages. Platform administrators do not receive blanket read access to private direct messages or groups merely by holding the admin role.

Group creation automatically makes the creator the owner. Owners and moderators can add members. Owners can transfer ownership to another active group member; they become a moderator and can then leave. Members can leave a group; group ownership must be transferred before an ordinary owner leaves or is removed. Direct message membership cannot be edited.

A message can mention only active staff who are already members of that conversation. Mention recipients are stored independently from message text. The unread cursor is stored per conversation/member pair, so reading one conversation does not clear unread state elsewhere.

## Data and delivery

Migration `0058_internal_team_messaging` creates:
- conversations (direct/group and message sequence state);
- active/historical membership rows and member role;
- ordered messages with sender-scoped client idempotency;
- mention records and membership audit events.

Migration `0059_team_message_reactions` adds the independent member-scoped reaction ledger.

Message persistence and a `team.message.created` outbox event are committed in the same D1 batch. Authors may edit or soft-delete their own messages for 15 minutes after sending; soft deletion preserves the sequence/tombstone, clears the message's mentions and reactions, and repairs the latest conversation preview. Reactions are unique per member/message/emoji, idempotent, and limited to the seven emojis exposed by the UI. Reaction queries require active conversation membership. The outbox publisher resolves recipients from active Team membership and publishes a metadata-only event to each member's private notification channel. The body is not copied into the outbox or push payload. The UI uses a short polling fallback for conversation lists and message history.

## Not included in this increment

- file/image attachments, voice/video calls or screen sharing;
- pinned messages or threaded reply trees;
- administrator-defined global spaces and cross-site policy controls;
- full-text search over historical message bodies;
- message retention and export controls;
- encrypted-at-rest end-to-end private messaging.

Apply migrations 0058 and 0059 to staging before deploying the Worker and test a direct conversation, group creation, membership removal, @mention, unread/read behavior and notification delivery with controlled staff accounts.
