import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyTracking } from '../../../tracking/types';
import type { PendingScale } from '../../../api/scaleApi';

/**
 * 会话绑定逻辑测试：
 * 登录（useChatbotStore.setPatient）→ tracking/scale/agent/ChildContext 同步绑定；
 * 退出/回登录页（LoginPage 的 reset 流程）→ 各 store 清空，避免串号；
 * 快速切换患者 → 旧患者仍在途的初始化结果/欢迎消息不得写入新患者会话。
 */

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

const memoryStorage = new Map<string, string>();
const localStorageStub = {
  getItem: (key: string) => memoryStorage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    memoryStorage.set(key, value);
  },
  removeItem: (key: string) => {
    memoryStorage.delete(key);
  },
  clear: () => memoryStorage.clear(),
};

beforeAll(() => {
  // 必须在动态 import store 之前准备好浏览器全局对象（agentChatService 在模块加载时读取 window）
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost:5175' },
    localStorage: localStorageStub,
  });
  vi.stubGlobal('localStorage', localStorageStub);
  vi.stubGlobal('fetch', fetchMock);
});

function setupFetch(handlers: { trackingHistory?: unknown[] } = {}) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/tracking/submit') && init?.method === 'POST') {
      return jsonResponse({ status: 'ok' });
    }
    if (url.includes('/api/integration/tracking/')) {
      return jsonResponse(handlers.trackingHistory ?? []);
    }
    if (url.includes('/api/chatbot/assessment-history/')) {
      return jsonResponse({ assessments: [] });
    }
    if (url.includes('/api/chatbot/health')) {
      return jsonResponse({ llm: false });
    }
    if (url.includes('/api/integration/scale/')) {
      return jsonResponse([]);
    }
    return jsonResponse({});
  });
}

async function loadModules() {
  vi.resetModules();
  const [chatbot, agent, scale, tracking, context] = await Promise.all([
    import('../useChatbotStore'),
    import('../useAgentStore'),
    import('../useScaleStore'),
    import('../../../tracking/store/useTrackingStore'),
    import('../../../context'),
  ]);
  return {
    useChatbotStore: chatbot.useChatbotStore,
    useAgentStore: agent.useAgentStore,
    useScaleStore: scale.useScaleStore,
    useTrackingStore: tracking.useTrackingStore,
    useChildContextStore: context.useChildContextStore,
  };
}

function makeDaily(date: string): Omit<DailyTracking, 'id' | 'patientId' | 'createdAt'> {
  return {
    date,
    pain: { id: '', date, hasPain: false, level: 0, location: [], trigger: '', description: '' },
    exercise: { id: '', date, completed: true, exercises: ['猫式伸展'], duration: 15, difficulty: 3, notes: '' },
    brace: { id: '', date, worn: false, hours: 0, comfort: 3, skinIssue: '无', adjustment: '' },
    abnormalSymptoms: [],
    abnormalNotes: '',
    mood: 4,
    sleep: 4,
    notes: '',
  };
}

beforeEach(() => {
  memoryStorage.clear();
  fetchMock.mockReset();
  setupFetch();
});

describe('登录/恢复会话的 patient 绑定', () => {
  it('setPatient（登录路径）同步绑定 tracking / scale / agent / ChildContext，并清空旧患者数据', async () => {
    const {
      useChatbotStore,
      useAgentStore,
      useScaleStore,
      useTrackingStore,
      useChildContextStore,
    } = await loadModules();

    // 模拟上一个患者残留的数据（例如未清理的本地缓存）
    useTrackingStore.getState().setPatient('p-old', '旧患者');
    useTrackingStore.getState().submitDaily(makeDaily('2026-08-29'));
    useScaleStore.setState({
      patientId: 'p-old',
      pendingScales: [
        {
          task_id: 'old-task',
          patient_id: 'p-old',
          patient_name: '旧患者',
          session_id: 'old-session',
          scale_id: 'SRS-22',
          status: 'pending',
          created_at: '2026-08-29T08:00:00.000Z',
        } as PendingScale,
      ],
      completedScales: [],
    });
    expect(useTrackingStore.getState().dailyRecords).toHaveLength(1);

    // 登录：setPatient 是所有登录入口的统一绑定点
    useChatbotStore.getState().setPatient('p1', '小明', {
      age: 9,
      sex: 'male',
      sessionId: 's1',
      answers: { name: '小明', from_screening: true },
    });

    expect(useChatbotStore.getState().patientId).toBe('p1');
    expect(useChatbotStore.getState().patientName).toBe('小明');

    // tracking：立即绑定新患者，旧患者打卡记录被清空
    expect(useTrackingStore.getState().patientId).toBe('p1');
    expect(useTrackingStore.getState().patientName).toBe('小明');
    expect(useTrackingStore.getState().dailyRecords).toEqual([]);
    expect(useTrackingStore.getState().alerts).toEqual([]);

    // scale：立即绑定新患者，旧患者待填量表被清空
    expect(useScaleStore.getState().patientId).toBe('p1');
    expect(useScaleStore.getState().pendingScales).toEqual([]);
    expect(useScaleStore.getState().completedScales).toEqual([]);

    // agent：身份/上下文初始化到新患者
    expect(useAgentStore.getState().patientId).toBe('p1');
    expect(useAgentStore.getState().patientName).toBe('小明');
    expect(useAgentStore.getState().patientAge).toBe(9);
    expect(useAgentStore.getState().patientSex).toBe('male');
    expect(useChildContextStore.getState().context.identity.patientId).toBe('p1');

    // 之后登录后新患者打卡应可成功（不再因 patientId 未设置而直接 return）
    expect(useTrackingStore.getState().submitDaily(makeDaily('2026-08-30'))).toBe(true);
    expect(useTrackingStore.getState().dailyRecords).toHaveLength(1);
    expect(useTrackingStore.getState().dailyRecords[0].patientId).toBe('p1');
  });

  it('登录后 loadHistory 可把服务端历史绑定到该患者（补全刷新后“今日已打卡”）', async () => {
    setupFetch({
      trackingHistory: [
        {
          id: 'h1',
          patient_id: 'p1',
          tracking_date: '2026-08-30',
          exercises_completed: [{ name: '臀桥', duration: 12, completed: true }],
          total_duration_min: 12,
          symptoms: { pain_level: 2, pain_location: '腰部', abnormal_symptoms: [], mood: 4 },
          notes: '',
          submitted_at: '2026-08-30T09:00:00.000Z',
        },
      ],
    });
    const { useChatbotStore, useTrackingStore } = await loadModules();

    useChatbotStore.getState().setPatient('p1', '小明', { age: 9, sex: 'male', sessionId: 's1' });
    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.patientId).toBe('p1');
    expect(state.dailyRecords).toHaveLength(1);
    expect(state.dailyRecords[0].patientId).toBe('p1');
    expect(state.dailyRecords[0].exercise.duration).toBe(12);
  });

  it('退出/回到登录页的 reset 流程会清空各 store 身份与数据', async () => {
    const {
      useChatbotStore,
      useAgentStore,
      useScaleStore,
      useTrackingStore,
      useChildContextStore,
    } = await loadModules();

    useChatbotStore.getState().setPatient('p1', '小明', { age: 9, sex: 'male', sessionId: 's1' });
    useTrackingStore.getState().submitDaily(makeDaily('2026-08-30'));
    expect(useTrackingStore.getState().dailyRecords).toHaveLength(1);

    // 模拟 LoginPage 挂载时的重置逻辑
    useChatbotStore.setState({ patientId: '', patientName: '', answers: {}, riskResult: null });
    useAgentStore.getState().resetAgent();
    useChildContextStore.getState().reset();
    useTrackingStore.getState().resetPatient();
    useScaleStore.getState().clearAll();

    expect(useChatbotStore.getState().patientId).toBe('');
    expect(useAgentStore.getState().patientId).toBeNull();
    expect(useAgentStore.getState().patientName).toBe('');
    expect(useAgentStore.getState().messages).toEqual([]);
    expect(useChildContextStore.getState().context.identity.patientId).toBe('');
    expect(useTrackingStore.getState().patientId).toBeNull();
    expect(useTrackingStore.getState().dailyRecords).toEqual([]);
    expect(useScaleStore.getState().patientId).toBeNull();
    expect(useScaleStore.getState().pendingScales).toEqual([]);
    expect(useScaleStore.getState().completedScales).toEqual([]);
  });

  it('快速切换患者时，旧患者仍在途的初始化结果/延迟欢迎消息不会写入新患者会话', async () => {
    const { useChatbotStore, useAgentStore } = await loadModules();

    useChatbotStore.getState().setPatient('p1', '小明', { age: 9, sex: 'male', sessionId: 's1' });
    await new Promise((resolve) => setTimeout(resolve, 40));

    // 旧患者的欢迎消息延迟 600ms；期间切换为 p2
    useChatbotStore.getState().setPatient('p2', '小红', { age: 11, sex: 'female', sessionId: 's2' });

    await new Promise((resolve) => setTimeout(resolve, 780));

    const agent = useAgentStore.getState();
    expect(agent.patientId).toBe('p2');
    expect(agent.patientName).toBe('小红');
    expect(agent.isBotTyping).toBe(false);
    expect(agent.messages.length).toBeGreaterThan(0);
    expect(agent.messages.some((message) => message.text.includes('小红'))).toBe(true);
    expect(agent.messages.some((message) => message.text.includes('小明'))).toBe(false);
  });
});
