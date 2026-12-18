import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyTracking } from '../types';

// ── 测试环境隔离：fetch / localStorage ──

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
// zustand persist 读取 window.localStorage，这里提供内存实现以避免测试相互污染
vi.stubGlobal('window', {
  location: { protocol: 'http:', host: 'localhost:5175' },
  localStorage: localStorageStub,
});
vi.stubGlobal('localStorage', localStorageStub);
vi.stubGlobal('fetch', fetchMock);

function localDate(offsetDays = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

interface ServerRecordOptions {
  id?: string;
  date?: string;
  pain?: number;
  painLocation?: string;
  mood?: number;
  abnormal?: string[];
  completed?: boolean;
  duration?: number;
  notes?: string;
  braceWorn?: boolean;
  braceHours?: number;
  braceSkinIssue?: string;
  sleep?: number;
}

function serverRecord(options: ServerRecordOptions = {}) {
  const date = options.date ?? localDate(0);
  return {
    id: options.id ?? 'record-1',
    patient_id: 'p1',
    patient_name: '小明',
    tracking_date: date,
    exercises_completed:
      options.completed === false
        ? []
        : [{ name: '猫式伸展', duration: options.duration ?? 15, completed: true }],
    total_duration_min: options.completed === false ? 0 : (options.duration ?? 15),
    symptoms: {
      pain_level: options.pain ?? 8,
      pain_location: options.painLocation ?? '颈部、上背部',
      abnormal_symptoms: options.abnormal ?? ['手脚麻木'],
      mood: options.mood ?? 2,
      ...(options.braceWorn !== undefined ? { brace_worn: options.braceWorn } : {}),
      ...(options.braceHours !== undefined ? { brace_hours: options.braceHours } : {}),
      ...(options.braceSkinIssue !== undefined ? { brace_skin_issue: options.braceSkinIssue } : {}),
      ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
    },
    notes: options.notes ?? '服务端记录',
    submitted_at: `${date}T08:00:00.000Z`,
    created_at: `${date}T08:00:00.000Z`,
  };
}

function localSubmit(overrides: Partial<DailyTracking> = {}): Omit<DailyTracking, 'id' | 'patientId' | 'createdAt'> {
  const date = overrides.date ?? localDate(0);
  return {
    date,
    pain: {
      id: '',
      date,
      hasPain: true,
      level: 1,
      location: ['颈部'],
      trigger: '',
      description: '',
    },
    exercise: {
      id: '',
      date,
      completed: true,
      exercises: ['猫式伸展'],
      duration: 20,
      difficulty: 3,
      notes: '',
    },
    brace: {
      id: '',
      date,
      worn: false,
      hours: 0,
      comfort: 3,
      skinIssue: '无',
      adjustment: '',
    },
    abnormalSymptoms: [],
    abnormalNotes: '',
    mood: 4,
    sleep: 4,
    notes: '本地新提交',
    ...overrides,
  };
}

async function loadStore() {
  vi.resetModules();
  return await import('../store/useTrackingStore');
}

/** 默认 fetch：GET 历史返回空数组；POST 打卡成功 */
function mockDefaultFetch() {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/tracking/submit') && init?.method === 'POST') {
      return jsonResponse({ status: 'ok' });
    }
    return jsonResponse([]);
  });
}

beforeEach(() => {
  memoryStorage.clear();
  fetchMock.mockReset();
  mockDefaultFetch();
});

describe('useTrackingStore — 打卡 / 历史同步', () => {
  it('loadHistory 将服务端记录映射为 DailyTracking（含疼痛/训练/症状/情绪）并生成预警', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tracking/submit')) return jsonResponse({ status: 'ok' });
      return jsonResponse([serverRecord()]);
    });

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');

    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.isLoadingHistory).toBe(false);
    expect(state.historyError).toBeNull();
    expect(state.dailyRecords).toHaveLength(1);

    const record = state.dailyRecords[0];
    expect(record.date).toBe(localDate(0));
    expect(record.patientId).toBe('p1');
    expect(record.id.startsWith('server-')).toBe(true);
    expect(record.pain).toMatchObject({ hasPain: true, level: 8, location: ['颈部', '上背部'] });
    expect(record.exercise).toMatchObject({
      completed: true,
      duration: 15,
      exercises: ['猫式伸展'],
    });
    expect(record.abnormalSymptoms).toEqual(['手脚麻木']);
    expect(record.mood).toBe(2);
    expect(record.notes).toBe('服务端记录');

    // 今日记录可从历史里读到（修复“刷新后今日已打卡丢失”）
    expect(state.getTodayRecord()?.date).toBe(localDate(0));

    // 服务端历史记录补齐预警
    const alertTypes = state.alerts.map((alert) => alert.type);
    expect(alertTypes).toEqual(
      expect.arrayContaining(['pain_increase', 'abnormal_symptom', 'mood_low']),
    );

    // 重复拉取不会产生重复记录/重复预警
    await useTrackingStore.getState().loadHistory('p1');
    const second = useTrackingStore.getState();
    expect(second.dailyRecords).toHaveLength(1);
    expect(second.alerts).toHaveLength(state.alerts.length);
  });

  it('同一天的服务端记录不覆盖本地新提交（本地优先），也不会带入旧预警', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tracking/submit')) return jsonResponse({ status: 'ok' });
      // 服务端当天记录：疼痛 8 分 + 情绪 2 分
      return jsonResponse([serverRecord({ pain: 8, mood: 2, abnormal: [] })]);
    });

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');

    expect(useTrackingStore.getState().submitDaily(localSubmit())).toBe(true);
    const localId = useTrackingStore.getState().dailyRecords[0].id;

    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.dailyRecords).toHaveLength(1);
    expect(state.dailyRecords[0].id).toBe(localId);
    expect(state.dailyRecords[0].pain.level).toBe(1);
    expect(state.dailyRecords[0].notes).toBe('本地新提交');
    // 本地记录无预警（疼痛 1、训练已完成、情绪 4），服务端旧预警不应混入
    expect(state.alerts).toEqual([]);
  });

  it('submitDaily 把 brace（worn/hours/skinIssue）与 sleep 随打卡一起提交给后端', async () => {
    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    const today = localDate(0);

    const ok = useTrackingStore.getState().submitDaily(
      localSubmit({
        date: today,
        brace: {
          id: '',
          date: today,
          worn: true,
          hours: 16,
          comfort: 4,
          skinIssue: '轻微发红',
          adjustment: '',
        },
        sleep: 2,
      }),
    );
    expect(ok).toBe(true);

    const postCall = fetchMock.mock.calls.find(
      (call) => (call[1] as RequestInit | undefined)?.method === 'POST',
    );
    expect(postCall).toBeDefined();
    const init = postCall?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      patient_id: string;
      tracking_date: string;
      notes: string;
      symptoms: Record<string, unknown>;
    };
    expect(body.patient_id).toBe('p1');
    expect(body.tracking_date).toBe(today);
    expect(body.notes).toBe('本地新提交');
    expect(body.symptoms).toMatchObject({
      pain_level: 1,
      pain_location: '颈部',
      abnormal_symptoms: [],
      mood: 4,
      brace_worn: true,
      brace_hours: 16,
      brace_skin_issue: '轻微发红',
      sleep: 2,
    });
  });

  it('loadHistory 映射服务端返回的 brace/sleep 字段，并用于支具趋势与皮肤预警', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tracking/submit')) return jsonResponse({ status: 'ok' });
      return jsonResponse([
        serverRecord({
          id: 'with-brace',
          pain: 1,
          mood: 3,
          abnormal: [],
          braceWorn: true,
          braceHours: 16,
          braceSkinIssue: '轻微发红',
          sleep: 2,
        }),
      ]);
    });

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.dailyRecords).toHaveLength(1);
    const record = state.dailyRecords[0];
    expect(record.brace).toMatchObject({
      worn: true,
      hours: 16,
      comfort: 3,
      skinIssue: '轻微发红',
    });
    expect(record.sleep).toBe(2);
    expect(record.mood).toBe(3);

    // 支具佩戴时长进入 7 天趋势；皮肤问题生成预警
    const summary = state.getSummary(7);
    expect(summary.braceTrend.hours).toEqual([16]);
    expect(summary.adherence.brace).toBe(14); // 1/7 天
    expect(state.alerts.some((alert) => alert.type === 'skin_issue')).toBe(true);
  });

  it('本地有、服务端暂时没有的日期会保留（离线提交/尚未落库）', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tracking/submit')) return jsonResponse({ status: 'ok' });
      return jsonResponse([
        serverRecord({ id: 'yesterday', date: localDate(-1), pain: 0, mood: 4, abnormal: [] }),
      ]);
    });

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    useTrackingStore.getState().submitDaily(localSubmit({ date: localDate(0) }));

    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.dailyRecords.map((record) => record.date)).toEqual([localDate(-1), localDate(0)]);
    expect(state.dailyRecords.find((record) => record.date === localDate(0))?.notes).toBe('本地新提交');
    expect(state.dailyRecords.find((record) => record.date === localDate(-1))?.id.startsWith('server-')).toBe(true);
  });

  it('切换患者立即清空旧患者数据，并丢弃在途的旧患者历史响应', async () => {
    let resolveFetch: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    fetchMock.mockImplementation(() => pending);

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    const loading = useTrackingStore.getState().loadHistory('p1');
    expect(useTrackingStore.getState().isLoadingHistory).toBe(true);

    // 切换患者：旧患者 p1 的在途响应返回后必须被丢弃
    useTrackingStore.getState().setPatient('p2', '小红');
    resolveFetch(jsonResponse([serverRecord()]));
    await loading;

    const state = useTrackingStore.getState();
    expect(state.patientId).toBe('p2');
    expect(state.patientName).toBe('小红');
    expect(state.dailyRecords).toEqual([]);
    expect(state.alerts).toEqual([]);
    expect(state.isLoadingHistory).toBe(false);
  });

  it('resetPatient（退出/登录页）清空身份与全部数据；无患者时 submitDaily 直接失败', async () => {
    const { useTrackingStore } = await loadStore();

    expect(useTrackingStore.getState().submitDaily(localSubmit())).toBe(false);
    expect(useTrackingStore.getState().dailyRecords).toEqual([]);

    useTrackingStore.getState().setPatient('p1', '小明');
    expect(useTrackingStore.getState().submitDaily(localSubmit())).toBe(true);
    expect(useTrackingStore.getState().dailyRecords).toHaveLength(1);

    useTrackingStore.getState().resetPatient();

    const state = useTrackingStore.getState();
    expect(state.patientId).toBeNull();
    expect(state.patientName).toBeNull();
    expect(state.dailyRecords).toEqual([]);
    expect(state.alerts).toEqual([]);
    expect(state.lastSubmitted).toBeNull();
  });

  it('同一天重复提交覆盖当天旧记录与旧预警，不产生重复打卡', async () => {
    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');

    // 第一次：未完成训练 → 有 exercise_missed 预警
    useTrackingStore.getState().submitDaily(
      localSubmit({
        pain: { id: '', date: localDate(0), hasPain: false, level: 0, location: [], trigger: '', description: '' },
        exercise: { id: '', date: localDate(0), completed: false, exercises: [], duration: 0, difficulty: 3, notes: '' },
      }),
    );
    expect(useTrackingStore.getState().alerts.some((alert) => alert.type === 'exercise_missed')).toBe(true);

    // 第二次（改填/双击）：完成训练、疼痛 2 分 → 只保留一条记录与最新预警
    useTrackingStore.getState().submitDaily(localSubmit({ notes: '第二次' }));

    const state = useTrackingStore.getState();
    expect(state.dailyRecords).toHaveLength(1);
    expect(state.dailyRecords[0].notes).toBe('第二次');
    expect(state.alerts.some((alert) => alert.type === 'exercise_missed')).toBe(false);
  });

  it('历史请求失败时保留本地记录、暴露 historyError，且不阻塞打卡', async () => {
    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    useTrackingStore.getState().submitDaily(localSubmit());

    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.historyError).toContain('network down');
    expect(state.isLoadingHistory).toBe(false);
    expect(state.dailyRecords).toHaveLength(1);
    expect(state.dailyRecords[0].notes).toBe('本地新提交');
  });

  it('兼容服务端包装结构 { records }、字符串化 JSON 字段以及 404 空结果', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/tracking/submit')) return jsonResponse({ status: 'ok' });
      return jsonResponse({
        records: [
          {
            id: 42,
            patient_id: 'p1',
            tracking_date: localDate(-2),
            exercises_completed: JSON.stringify([{ name: '臀桥', duration: 10, completed: true }]),
            total_duration_min: 10,
            symptoms: JSON.stringify({
              pain_level: 3,
              pain_location: '腰部,腿部',
              abnormal_symptoms: [],
              mood: 4,
            }),
            notes: '',
            submitted_at: `${localDate(-2)}T09:00:00.000Z`,
          },
        ],
      });
    });

    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');
    await useTrackingStore.getState().loadHistory('p1');

    const record = useTrackingStore.getState().dailyRecords[0];
    expect(record.id).toBe('server-42');
    expect(record.date).toBe(localDate(-2));
    expect(record.exercise).toMatchObject({ completed: true, duration: 10, exercises: ['臀桥'] });
    expect(record.pain).toMatchObject({ hasPain: true, level: 3, location: ['腰部', '腿部'] });
    expect(record.mood).toBe(4);

    // 404 视为该患者暂无历史，不产生错误状态
    fetchMock.mockImplementation(async () => jsonResponse({ detail: 'not found' }, 404));
    const fresh = await loadStore();
    // 新模块会从 localStorage 恢复上一条测试的数据：先走一遍退出重置
    fresh.useTrackingStore.getState().resetPatient();
    fresh.useTrackingStore.getState().setPatient('p1', '小明');
    await fresh.useTrackingStore.getState().loadHistory('p1');
    expect(fresh.useTrackingStore.getState().historyError).toBeNull();
    expect(fresh.useTrackingStore.getState().dailyRecords).toEqual([]);
  });

  it('getWeekCompletion 使用本地日期：今天落在正确的星期列，打卡后标记完成', async () => {
    const { useTrackingStore } = await loadStore();
    useTrackingStore.getState().setPatient('p1', '小明');

    const todayIndex = (new Date().getDay() + 6) % 7; // 周一=0 … 周日=6
    const before = useTrackingStore.getState().getWeekCompletion();
    expect(before).toHaveLength(7);
    expect(before.filter((day) => day.isToday)).toHaveLength(1);
    expect(before[todayIndex].isToday).toBe(true);
    expect(before[todayIndex].completed).toBe(false);

    useTrackingStore.getState().submitDaily(localSubmit());

    const after = useTrackingStore.getState().getWeekCompletion();
    expect(after[todayIndex].isToday).toBe(true);
    expect(after[todayIndex].completed).toBe(true);
    expect(after.filter((day) => day.completed)).toHaveLength(1);
  });
});

describe('mapServerRecordToDaily', () => {
  it('非法/缺日期记录返回 null，缺失字段使用安全默认值', async () => {
    const { mapServerRecordToDaily } = await loadStore();

    expect(mapServerRecordToDaily({ tracking_date: '' } as never, 'p1')).toBeNull();

    const mapped = mapServerRecordToDaily(
      {
        patient_id: 'p1',
        tracking_date: localDate(-1),
        symptoms: null,
        exercises_completed: null,
        total_duration_min: null,
      } as never,
      'p1',
    );
    expect(mapped).not.toBeNull();
    expect(mapped).toMatchObject({
      patientId: 'p1',
      date: localDate(-1),
      abnormalSymptoms: [],
      notes: '',
    });
    expect(mapped?.pain.hasPain).toBe(false);
    expect(mapped?.exercise.completed).toBe(false);
    expect(mapped?.mood).toBe(3);
    expect(mapped?.sleep).toBe(3);
    expect(mapped?.brace).toMatchObject({ worn: false, hours: 0, skinIssue: '无' });
  });
});

describe('派生值纯函数（供组件 useMemo 使用，selector 不得直接调用）', () => {
  it('computeTrackingSummary / selectAlerts / findTodayRecord / computeWeekCompletion 与 store getter 结果一致且不修改原始 state', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/tracking/submit') && init?.method === 'POST') {
        return jsonResponse({ status: 'ok' });
      }
      // 昨天：服务端未完成训练、疼痛 4
      return jsonResponse([
        serverRecord({
          id: 'yesterday',
          date: localDate(-1),
          pain: 4,
          mood: 3,
          abnormal: [],
          completed: false,
          duration: 0,
        }),
      ]);
    });

    const {
      useTrackingStore,
      computeTrackingSummary,
      selectAlerts,
      findTodayRecord,
      computeWeekCompletion,
    } = await loadStore();

    useTrackingStore.getState().setPatient('p1', '小明');
    // 今天：本地新提交（疼痛 1、情绪 4、训练完成）
    useTrackingStore.getState().submitDaily(localSubmit());
    await useTrackingStore.getState().loadHistory('p1');

    const state = useTrackingStore.getState();
    expect(state.dailyRecords).toHaveLength(2);
    expect(state.alerts).toHaveLength(1); // 昨天的 exercise_missed；今天本地记录无预警
    expect(state.alerts.map((alert) => alert.type)).toEqual(['exercise_missed']);

    const raw = {
      patientId: state.patientId,
      patientName: state.patientName,
      dailyRecords: state.dailyRecords,
      alerts: state.alerts,
    };

    const summary = computeTrackingSummary(raw, 7);
    expect(summary).toEqual(state.getSummary(7));
    expect(summary.painTrend.levels).toEqual([4, 1]);
    expect(summary.exerciseTrend.completed).toEqual([false, true]);
    expect(summary.alerts.map((alert) => alert.type)).toEqual(['exercise_missed']);

    expect(selectAlerts(state.alerts, true)).toEqual(state.getAlerts(true));
    expect(selectAlerts(state.alerts, false)).toEqual(state.alerts);
    expect(selectAlerts(undefined, true)).toEqual([]);

    // 返回的是原始数组中的同一个对象引用（可与 selector 的 Object.is 快照稳定要求兼容）
    expect(findTodayRecord(state.dailyRecords)).toBe(state.dailyRecords[1]);
    expect(findTodayRecord(state.dailyRecords)).toBe(state.getTodayRecord());
    expect(findTodayRecord(undefined)).toBeUndefined();

    expect(computeWeekCompletion(state.dailyRecords, state.patientId)).toEqual(
      state.getWeekCompletion(),
    );

    // 纯函数不修改原始 state
    expect(state.dailyRecords.map((record) => record.date)).toEqual([localDate(-1), localDate(0)]);
    expect(state.alerts).toHaveLength(1);

    // 每次调用都会返回新对象/新数组 —— 正因如此，这些派生函数必须在 useMemo 中调用，
    // 不能写进 useTrackingStore(selector)（否则 Zustand v5 getSnapshot 不稳定 → 无限循环）。
    expect(computeTrackingSummary(raw, 7)).not.toBe(summary);
    expect(selectAlerts(state.alerts, true)).not.toBe(state.alerts);
  });
});
