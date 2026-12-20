# HelpCenter Team messaging

The Team workspace at `/agent/team.html` is internal staff communication. It is separate from:
- customer email in HelpCenter Mail at `/agent/email.html`;
- customer tickets and live chats in the Support workspace at `/agent.html`.

Team data is stored only in `support_team_*` tables. Messages do not enter customer transcripts, customer email or ticket history.

## Included workflows

- Start a one-to-one direct message with another active staff member. A pair has one reusable direct conversation.
- Create a named group space and select colleagues to add.
- Send messages with client idempotency keys, reply-to references and explicit @mention targets. Replies show a quoted original-message preview, reply counts and a paginated thread viewer with member-only attachments.
- Edit or soft-delete your own messages within 15 minutes of sending; apply or remove supported emoji reactions on messages you can read.
- Pin up to ten important messages in a conversation. Pins are visible to all active members and link back to the original message.
- Save conversations to a private per-staff Saved list without changing other members' conversation lists.
- Upload up to five PDF, JPG, PNG, GIF, WebP or TXT files (maximum 10 MB each) with a Team message.
- Open recent message history and search historical message text or attachment filenames across active memberships. Filter by conversation, sender, inclusive date range and messages with files; results open the surrounding message history.
- See member-specific unread counts and mentions, and mark a conversation read. Message authors see per-message read receipts when other active members have read through that message; receipts are limited to the members of that conversation.
- See which conversation members are active now, who is typing in the open conversation, and each member's presence in the People panel. Presence is session-scoped, renewed by short heartbeats, and automatically expires; typing expires after 15 seconds without a refresh.
- Add or remove group members according to group ownership/moderator permissions. Supervisors and administrators can administer membership.
- Configure personal Team alerts: all messages, @mentions only or off; desktop browser alerts and sound can be enabled independently. Conversation mute remains a per-conversation override. Notification payloads contain identifiers and routing metadata, not message bodies.

## Access rules

Every API requires a valid HelpCenter staff session and an active agent, supervisor or administrator role. A staff member must be an active member of a conversation to read its details or messages. Platform administrators do not receive blanket read access to private direct messages or groups merely by holding the admin role.

Group creation automatically makes the creator the owner. Owners and moderators can add members. Owners can transfer ownership to another active group member; they become a moderator and can then leave. Members can leave a group; group ownership must be transferred before an ordinary owner leaves or is removed. Direct message membership cannot be edited.

A message can mention only active staff who are already members of that conversation. Mention recipients are stored independently from message text. The unread cursor is stored per conversation/member pair, so reading one conversation does not clear unread state elsewhere. The same cursor powers per-message read receipts: an author can see which active members have read through each of their messages. Receipts are calculated from active membership and current read cursors, are not stored as a separate event stream, and are not returned for messages authored by other members in the viewer's response.

## Data and delivery

Migration `0058_internal_team_messaging` creates:
- conversations (direct/group and message sequence state);
- active/historical membership rows and member role;
- ordered messages with sender-scoped client idempotency;
- mention records and membership audit events.

Migration `0059_team_message_reactions` adds the independent member-scoped reaction ledger.

Migration `0060_team_file_attachments` adds Team-only private attachment metadata, scan leases, retry state and scanner event history. File objects use the existing private `SUPPORT_ATTACHMENTS` R2 bucket and are processed by the existing private `ATTACHMENT_SCANNER` service binding.

Migration `0061_team_message_search_index` adds a chronological index for bounded date-ordered Team message search. Search uses only the caller's active conversation memberships, excludes deleted messages and returns no message content for conversations the caller has left or never joined.

Migration `0062_team_pins_and_saved_conversations` adds shared conversation pins and private per-staff saved-conversation records.

Migration `0063_team_presence_and_typing` adds one expiring presence record per staff browser session, with optional active-conversation and typing-expiry fields. Presence is treated as online for 45 seconds after the last heartbeat; typing expires after 15 seconds. The API only accepts active staff sessions and verifies active membership before associating a session with a conversation. The UI sends heartbeats while visible, clears the session on tab hide/close where possible, and relies on expiry as the fallback. Multiple tabs are tracked independently.

Message persistence and a `team.message.created` outbox event are committed in the same D1 batch. Reply context and thread reads are restricted to active conversation members; replies are ordered by message sequence and paginated without mixing unrelated conversation messages. Authors may edit or soft-delete their own messages for 15 minutes after sending; soft deletion preserves the sequence/tombstone, clears the message's mentions and reactions, and repairs the latest conversation preview. Reactions are unique per member/message/emoji, idempotent, and limited to the seven emojis exposed by the UI. Reaction queries require active conversation membership. Files are first stored as staged objects with a 24-hour expiry and `scan_status='pending'`. A message can attach only staged files uploaded by its sender to the same conversation; message creation and attachment linking are committed together. Attached files remain unavailable while pending and are downloadable only after the scanner returns a digest-matched `clean` verdict. Rejected files are blocked; scanner/network failures retain quarantine and retry with backoff. Downloads require current active Team membership and are served as private, no-store attachments with `nosniff`. Soft-deleting a message marks its attachments for private R2 cleanup. A scheduled worker scans pending Team files and purges expired/orphaned/deleted staged objects. The outbox publisher resolves recipients from active Team membership, per-conversation mute state and each member's all/mentions/off alert mode, then publishes a metadata-only event to the member's private notification channel. Web Push fan-out additionally respects the desktop-alert preference. The browser applies the sound preference when handling Team events. Message bodies are not copied into the outbox or push payload. Team workspaces subscribe to the existing private realtime channel; the short polling loop remains as a fallback for conversation lists and message history.

## Not included in this increment

- voice/video calls or screen sharing;
- nested multi-level thread trees (replies remain attached to the message they directly reference);
- administrator-defined global spaces and cross-site policy controls;
- cross-workspace search across customer email, Support tickets and Team messages;
- message retention and export controls;
- encrypted-at-rest end-to-end private messaging.

Apply migrations 0058, 0059, 0060, 0061, 0062, 0063, 0064 and 0065 to staging before deploying the Worker. Verify the private R2 `SUPPORT_ATTACHMENTS` and scanner `ATTACHMENT_SCANNER` bindings. Test a direct conversation, group creation, membership removal, @mention, unread/read behavior, upload/quarantine, clean and rejected scan results, authorized downloads and expiry cleanup with controlled staff accounts.


Migration `0064_team_notification_preferences` adds a member-private mute preference for each conversation. The outbox recipient resolver excludes currently muted members from both realtime and web-push fan-out. Mute expiry is evaluated at fan-out time; after expiry, notifications resume automatically. Mute preferences never affect other members and do not change read cursors, message visibility or conversation membership.


Migration `0065_team_notification_settings` stores one private settings record per staff principal. Alert mode supports all Team messages, direct @mentions only, or off. Desktop alerts and sound are independent flags; disabling desktop alerts only suppresses Team Web Push and does not disable Support or Mail notifications. The setting does not alter membership, message history or unread cursors.
