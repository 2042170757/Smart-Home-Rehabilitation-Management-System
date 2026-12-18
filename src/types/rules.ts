import type { FollowupDetail, FollowupListResponse } from './feedback';

export interface MessageItem {
  id: number;
  recipient_account_id: number;
  recipient_role: string;
  template: string;
  title: string;
  body: string;
  link: string | null;
  related_type?: string | null;
  related_id?: string | null;
  is_read: boolean;
  read_at?: string | null;
  auto_reminder: boolean;
  created_at: string;
}

export interface MessagesResponse {
  messages: MessageItem[];
  unread_count: number;
}

export interface RuleConfig {
  barriers: Record<string, { label: string; rule?: string }>;
  rules: {
    'T-02': { threshold: number; window_days: number };
    'T-03': { threshold: number; window_days: number };
    'T-04': { threshold: number; window_days: number };
    'T-05': { grace_hours: number };
    'T-06': { threshold: number; window_days: number };
    cooldown_hours: number;
    auto_adjust: boolean;
    reminder_shift_minutes: number;
    verify_once: boolean;
  };
  message_templates: Record<string, { title: string; body: string }>;
}

export interface ConfigVersion {
  id?: number;
  version_no: number;
  config: RuleConfig;
  note?: string | null;
  created_by_account_id?: number | null;
  created_at?: string;
}

export interface AdminConfigResponse {
  current: ConfigVersion;
  history: ConfigVersion[];
}

export type { FollowupDetail, FollowupListResponse };
