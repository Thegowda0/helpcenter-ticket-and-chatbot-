# Ticket retention and deletion safeguards

- Archiving is a workflow state, not deletion. Ticket messages, attachments, assignment history, and audit records remain stored.
- There is no permanent ticket-deletion endpoint for customers or staff.
- Supervisors and administrators can place/release a preservation hold using `POST /v1/tickets/{ticketId}/retention-hold`.
- A hold requires a reason of 8–500 characters. The actor, action, reason, and timestamp are recorded in the audit trail in the same D1 batch as the hold state.
- A hold does not alter ticket status, message visibility, conversation state, or attachment state.
- No automated purge is enabled. Any future purge must be a separately reviewed maintenance workflow, honor active holds, preserve legally required audit records, validate retention eligibility, and be tested against backups.
- Migration 0014 is additive and must be applied to staging before runtime verification; migrations are not run automatically during deployment.
