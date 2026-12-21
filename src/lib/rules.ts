import type { LeadStatus, MessageStatus, ResponseType } from './types';

/**
 * Pure business rules that mirror the database triggers in migrations 0002/0003.
 * The database remains the source of truth; these helpers keep the UI and tests aligned.
 */

export function canMarkAsSent(status: MessageStatus): boolean {
  return status === 'approved';
}

export function isSendConfirmed(status: MessageStatus): boolean {
  return status === 'sent' || status === 'manual_sent';
}

export function statusAfterContentEdit(previous: MessageStatus): MessageStatus {
  if (previous === 'approved' || previous === 'sent' || previous === 'manual_sent') return 'pending_approval';
  if (previous === 'rejected') return 'pending_approval';
  return previous === 'draft' ? 'draft' : 'pending_approval';
}

export function leadStatusForResponse(type: ResponseType): LeadStatus | null {
  switch (type) {
    case 'positive':
      return 'interested';
    case 'negative':
      return 'not_interested';
    case 'more_info':
      return 'response_received';
    case 'meeting_request':
    case 'purchase_interest':
      return 'negotiation';
    default:
      return null;
  }
}

export interface FollowUpEligibilityInput {
  optedOut: boolean;
  status: LeadStatus;
  responses: { response_type: ResponseType }[];
}

export function followUpBlockedReason(input: FollowUpEligibilityInput): string | null {
  if (input.optedOut) return 'Follow-up blocked: the prospect opted out.';
  if (['converted', 'not_interested', 'archived'].includes(input.status)) return 'Follow-up blocked: the lead is closed.';
  if (input.responses.some((r) => r.response_type !== 'no_response')) return 'Follow-up blocked: the prospect has already replied.';
  return null;
}

export function allowedSenderRoles(role: string | null): boolean {
  return role === 'owner' || role === 'admin' || role === 'member';
}
