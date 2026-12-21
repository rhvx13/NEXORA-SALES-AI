import { supabase } from './supabase';

export async function logAudit(
  workspaceId: string,
  action: string,
  entityType: string,
  entityId?: string | null,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await supabase.from('audit_logs').insert({
      workspace_id: workspaceId,
      action,
      entity_type: entityType,
      entity_id: entityId ?? null,
      metadata,
    });
  } catch {
    // Audit logging must not block the user action.
  }
}

export async function pushNotification(
  workspaceId: string,
  type: 'new_lead' | 'pending_approval' | 'follow_up_due' | 'customer_response' | 'converted' | 'system_error' | 'info',
  title: string,
  body: string,
  entityType = '',
  entityId: string | null = null,
): Promise<void> {
  try {
    await supabase.from('notifications').insert({
      workspace_id: workspaceId,
      type,
      title,
      body,
      entity_type: entityType,
      entity_id: entityId,
    });
    window.dispatchEvent(new Event('nexora:notifications'));
  } catch {
    // Non-blocking.
  }
}

export async function logClientActivity(
  workspaceId: string,
  leadId: string,
  activityType: string,
  description: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    await supabase.from('lead_activities').insert({
      workspace_id: workspaceId,
      lead_id: leadId,
      activity_type: activityType,
      description,
      metadata,
    });
  } catch {
    // Non-blocking.
  }
}
