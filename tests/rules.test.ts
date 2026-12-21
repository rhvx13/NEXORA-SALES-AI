import { describe, expect, it } from 'vitest';
import {
  allowedSenderRoles,
  canMarkAsSent,
  followUpBlockedReason,
  isSendConfirmed,
  leadStatusForResponse,
  statusAfterContentEdit,
} from '../src/lib/rules';

describe('approval rules', () => {
  it('never allows sending before approval', () => {
    expect(canMarkAsSent('pending_approval')).toBe(false);
    expect(canMarkAsSent('draft')).toBe(false);
    expect(canMarkAsSent('rejected')).toBe(false);
    expect(canMarkAsSent('approved')).toBe(true);
  });

  it('counts only confirmed send states as sent', () => {
    expect(isSendConfirmed('sent')).toBe(true);
    expect(isSendConfirmed('manual_sent')).toBe(true);
    expect(isSendConfirmed('approved')).toBe(false);
    expect(isSendConfirmed('pending_approval')).toBe(false);
  });

  it('requires approval again after editing an approved or sent message', () => {
    expect(statusAfterContentEdit('approved')).toBe('pending_approval');
    expect(statusAfterContentEdit('sent')).toBe('pending_approval');
    expect(statusAfterContentEdit('manual_sent')).toBe('pending_approval');
    expect(statusAfterContentEdit('rejected')).toBe('pending_approval');
    expect(statusAfterContentEdit('pending_approval')).toBe('pending_approval');
  });

  it('keeps a plain draft as draft when only saved', () => {
    expect(statusAfterContentEdit('draft')).toBe('draft');
  });
});

describe('customer response rules', () => {
  it('maps each response type to the expected pipeline status', () => {
    expect(leadStatusForResponse('positive')).toBe('interested');
    expect(leadStatusForResponse('negative')).toBe('not_interested');
    expect(leadStatusForResponse('more_info')).toBe('response_received');
    expect(leadStatusForResponse('meeting_request')).toBe('negotiation');
    expect(leadStatusForResponse('purchase_interest')).toBe('negotiation');
    expect(leadStatusForResponse('no_response')).toBeNull();
  });
});

describe('follow-up rules', () => {
  const base = { optedOut: false, status: 'contacted' as const, responses: [] };

  it('allows a follow-up when the lead was contacted and did not reply', () => {
    expect(followUpBlockedReason(base)).toBeNull();
    expect(followUpBlockedReason({ ...base, responses: [{ response_type: 'no_response' }] })).toBeNull();
  });

  it('blocks follow-ups after any real reply', () => {
    for (const type of ['positive', 'negative', 'more_info', 'meeting_request', 'purchase_interest'] as const) {
      expect(followUpBlockedReason({ ...base, responses: [{ response_type: type }] })).toContain('already replied');
    }
  });

  it('blocks follow-ups when the prospect opted out', () => {
    expect(followUpBlockedReason({ ...base, optedOut: true })).toContain('opted out');
  });

  it('blocks follow-ups for closed leads', () => {
    for (const status of ['converted', 'not_interested', 'archived'] as const) {
      expect(followUpBlockedReason({ ...base, status })).toContain('closed');
    }
  });

  it('allows only active workspace roles to act', () => {
    expect(allowedSenderRoles('owner')).toBe(true);
    expect(allowedSenderRoles('member')).toBe(true);
    expect(allowedSenderRoles('viewer')).toBe(false);
    expect(allowedSenderRoles(null)).toBe(false);
  });
});
