/**
 * src/services/types.ts — 统一 API 类型定义
 *
 * 与 server/types.ts 对齐，作为前端所有 API 调用的共享类型源。
 * 所有 use* hooks、store slices、组件中重复定义的类型在此统一维护。
 */

// ── 家庭码绑定 ──

export interface FamilyLoginResponse {
  patient_id: string;
  display_name: string;
  sex: string;
  age: number | null;
  height_cm: number | null;
  session_id: string;
}

// ── 评估摘要 ──

export interface AssessmentSummary {
  summary_id: string;
  patient_id: string;
  patient_name: string | null;
  session_id: string;
  risk_level: string;       // none | low | medium | high
  risk_label: string;
  summary_text: string;
  concerns: string[];
  recommendations: string[];
  created_at: string;
  /** Phase 6: 翻译后的家长友好版评估摘要（JSON） */
  translated_summary_text?: string | null;
}

// ── 训练处方 ──

export interface TreatmentPlan {
  plan_id: string;
  patient_id: string;
  patient_name: string | null;
  therapist_name: string | null;
  plan_content: string;     // Markdown 格式（康复师原始版）
  status: string;            // pending | acknowledged | in_progress | completed
  created_at: string;
  updated_at: string | null;
  /** Phase 6: 翻译后的家长友好版训练处方（JSON） */
  translated_plan_content?: string | null;
}

// ── 日常追踪 ──

export interface TrackingSubmitPayload {
  patient_id: string;
  patient_name: string | null;
  tracking_date: string;
  exercises_completed: Array<{
    name: string;
    duration: number;
    completed: boolean;
  }>;
  total_duration_min: number;
  symptoms: {
    pain_level: number;
    pain_location: string;
    abnormal_symptoms: string[];
    mood: number;
    /** 可选：支具佩戴信息（后端新增字段；缺省时后端按未佩戴/0 小时处理） */
    brace_worn?: boolean;
    brace_hours?: number;
    brace_skin_issue?: string;
    /** 可选：昨晚睡眠 1-5 分 */
    sleep?: number;
  };
  notes: string;
}

/**
 * 服务端返回的打卡历史记录。
 * GET /api/integration/tracking/{patientId}
 * 注意：当前服务端模型不包含支具（brace）与睡眠（sleep）字段，前端映射时使用中性默认值。
 */
export interface TrackingHistoryRecord {
  id?: string;
  patient_id?: string;
  patient_name?: string | null;
  tracking_date: string;
  exercises_completed?: Array<{
    name?: string;
    duration?: number;
    completed?: boolean;
  }> | null;
  total_duration_min?: number | null;
  symptoms?: {
    pain_level?: number | null;
    pain_location?: string | null;
    abnormal_symptoms?: string[] | null;
    mood?: number | null;
    brace_worn?: boolean | null;
    brace_hours?: number | null;
    brace_skin_issue?: string | null;
    sleep?: number | null;
  } | null;
  notes?: string | null;
  submitted_at?: string | null;
  created_at?: string | null;
}

// ── 量表系统 ──

export interface PendingScale {
  task_id: string;
  patient_id: string;
  patient_name: string | null;
  session_id: string;
  scale_id: string;
  status: 'pending' | 'completed';
  created_at: string;
  /** Phase 6: 翻译后的家长友好版量表说明（JSON） */
  translated_scale_content?: string | null;
}

export interface ScaleSubmitPayload<T = unknown> {
  task_id: string;
  session_id: string;
  patient_id?: string;
  scale_data: T;
}

export interface ScaleSubmitResponse {
  status: string;
  /** 服务端提交成功后返回的任务 ID，可用于本地去重/对齐 */
  task_id?: string;
}

// ── Phase 6: 翻译后的结构化内容 ──

/** 翻译后的单个训练动作 */
export interface TranslatedExercise {
  name: string;
  purpose: string;
  how_to_do: string[];
  dosage: {
    sets?: string;
    reps?: string;
    frequency?: string;
  };
  cautions: string[];
  child_tips: string[];
}

/** 翻译后的训练处方（parsed from translated_plan_content JSON） */
export interface TranslatedPlan {
  parent_title: string;
  today_focus: string;
  estimated_minutes: number;
  exercises: TranslatedExercise[];
  stop_conditions: string[];
  contact_therapist_when: string[];
}

/** 翻译后的量表说明（parsed from translated_scale_content JSON） */
export interface TranslatedScale {
  scale_name: string;
  scale_description: string;
  parent_guide: string;
  estimated_minutes: number;
  encouragement: string;
}

/** 翻译后的评估摘要（parsed from translated_summary_text JSON） */
export interface TranslatedAssessment {
  parent_summary: string;
  what_this_means: string;
  positive_note: string;
  key_concerns: string[];
  next_steps: string[];
  when_to_worry: string[];
}

// ── API 统一响应 ──

export interface ApiResponse<T = unknown> {
  status: 'ok' | 'error';
  data?: T;
  error?: string;
}
