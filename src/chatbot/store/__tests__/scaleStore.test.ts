import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScaleData, ScaleSubmitPayload } from '../../../api/scaleApi';

// ── fetch 模拟 ──

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

vi.stubGlobal('fetch', fetchMock);

const TODAY = '2026-08-30';

function pendingTask(taskId = 't1', scaleId = 'SRS-22') {
  return {
    task_id: taskId,
    patient_id: 'p1',
    patient_name: '小明',
    session_id: 's1',
    scale_id: scaleId,
    status: 'pending',
    created_at: `${TODAY}T08:00:00.000Z`,
  };
}

const standardScaleData: ScaleData = {
  scaleId: 'SRS-22',
  scaleName: 'SRS-22 脊柱侧弯生活质量问卷',
  filledBy: 'parent',
  totalScore: 36,
  maxScore: 60,
  percentageScore: 60,
  dimensions: { functionActive: 3, pain: 3, selfImage: 3, mentalHealth: 3, satisfaction: 3 },
  answers: [
    {
      questionId: 'f1',
      questionText: '日常活动是否受限？',
      category: 'functionActive',
      score: 3,
      answerText: '一般',
    },
  ],
  createdAt: 1,
};

function submitPayload(taskId = 't1'): ScaleSubmitPayload {
  return {
    task_id: taskId,
    session_id: 's1',
    patient_id: 'p1',
    scale_data: standardScaleData,
  };
}

/** 服务端已完成记录（故意把 scale_data 序列化成字符串，模拟 SQLite JSON 字段） */
function serverScaleRecord(taskId = 't1', overrides: Record<string, unknown> = {}) {
  return {
    task_id: taskId,
    patient_id: 'p1',
    session_id: 's1',
    scale_id: 'SRS-22',
    status: 'completed',
    scale_data: JSON.stringify(standardScaleData),
    created_at: `${TODAY}T08:30:00.000Z`,
    submitted_at: `${TODAY}T08:30:00.000Z`,
    ...overrides,
  };
}

async function loadStore() {
  vi.resetModules();
  return await import('../useScaleStore');
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('useScaleStore — 待填 / 已完成列表与提交', () => {
  it('按患者加载待填与已完成列表（已完成接口兼容 JSON 字符串 scale_data）', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1'), pendingTask('t2', 'HOME_WEEKLY_FEEDBACK_V1')]);
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse([serverScaleRecord('t0')]);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');

    await Promise.all([
      useScaleStore.getState().fetchPendingScales('p1'),
      useScaleStore.getState().fetchCompletedScales('p1'),
    ]);

    const state = useScaleStore.getState();
    expect(state.patientId).toBe('p1');
    expect(state.pendingScales.map((task) => task.task_id)).toEqual(['t1', 't2']);
    expect(state.completedScales).toHaveLength(1);
    expect(state.completedScales[0].task_id).toBe('t0');
    // scale_data 被解析为对象，报告页不再因字符串执行 `in` 而崩溃
    expect(state.completedScales[0].scale_data).toMatchObject({
      scaleId: 'SRS-22',
      percentageScore: 60,
      dimensions: { functionActive: 3 },
    });
    expect(state.isLoading).toBe(false);
    expect(state.isLoadingCompleted).toBe(false);
    expect(state.error).toBeNull();
    expect(state.completedError).toBeNull();
  });

  it('提交成功后：本地乐观更新从待填移除并进入已完成；服务端刷新后按 task_id 去重', async () => {
    let serverResults: unknown[] = [];
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/scale/submit') && init?.method === 'POST') {
        serverResults = [serverScaleRecord('t1')];
        return jsonResponse({ status: 'ok', task_id: 't1' });
      }
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1')]);
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse(serverResults);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');
    await useScaleStore.getState().fetchPendingScales('p1');
    await useScaleStore.getState().fetchCompletedScales('p1');
    expect(useScaleStore.getState().pendingScales).toHaveLength(1);
    expect(useScaleStore.getState().completedScales).toHaveLength(0);

    await useScaleStore.getState().submitScaleTask(submitPayload('t1'), standardScaleData);

    let state = useScaleStore.getState();
    expect(state.isSubmitting).toBe(false);
    expect(state.error).toBeNull();
    expect(state.pendingScales).toEqual([]);
    expect(state.completedScales).toHaveLength(1);
    expect(state.completedScales[0]).toMatchObject({
      task_id: 't1',
      patient_id: 'p1',
      scale_id: 'SRS-22',
      status: 'completed',
    });
    expect(state.completedScales[0].scale_data?.percentageScore).toBe(60);

    // 服务端已落库 → 刷新合并去重，仍只有一条
    await useScaleStore.getState().fetchCompletedScales('p1');
    state = useScaleStore.getState();
    expect(state.completedScales).toHaveLength(1);
    expect(state.completedScales[0].task_id).toBe('t1');

    // 重新拉取待填：服务端也已清空 t1
    fetchMock.mockImplementation(async () => jsonResponse([]));
    await useScaleStore.getState().fetchPendingScales('p1');
    expect(useScaleStore.getState().pendingScales).toEqual([]);
  });

  it('服务端列表暂未包含刚提交的记录时，刷新合并保留本地新提交（不出现空列表）', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/scale/submit') && init?.method === 'POST') {
        return jsonResponse({ status: 'ok', task_id: 't1' });
      }
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1')]);
      // 服务端结果接口暂时返回空（模拟写入延迟）
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');
    await useScaleStore.getState().fetchPendingScales('p1');
    await useScaleStore.getState().fetchCompletedScales('p1');

    await useScaleStore.getState().submitScaleTask(submitPayload('t1'), standardScaleData);
    await useScaleStore.getState().fetchCompletedScales('p1');

    const state = useScaleStore.getState();
    expect(state.completedScales).toHaveLength(1);
    expect(state.completedScales[0].task_id).toBe('t1');
    expect(state.completedScales[0].scale_data?.percentageScore).toBe(60);
  });

  it('提交失败：抛出错误并设置 error，待填列表保留、不写入已完成', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/scale/submit') && init?.method === 'POST') {
        return jsonResponse({ detail: 'boom' }, 500);
      }
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1')]);
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');
    await useScaleStore.getState().fetchPendingScales('p1');

    await expect(
      useScaleStore.getState().submitScaleTask(submitPayload('t1'), standardScaleData),
    ).rejects.toThrow();

    const state = useScaleStore.getState();
    expect(state.isSubmitting).toBe(false);
    expect(state.error).toContain('500');
    expect(state.pendingScales.map((task) => task.task_id)).toEqual(['t1']);
    expect(state.completedScales).toEqual([]);

    // 清除错误后重试逻辑可用
    useScaleStore.getState().clearError();
    expect(useScaleStore.getState().error).toBeNull();
  });

  it('已完成列表加载失败：设置 completedError 且不丢本地已提交记录', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/scale/submit') && init?.method === 'POST') {
        return jsonResponse({ status: 'ok', task_id: 't1' });
      }
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1')]);
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse({ detail: 'db down' }, 500);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');
    await useScaleStore.getState().submitScaleTask(submitPayload('t1'), standardScaleData);
    await useScaleStore.getState().fetchCompletedScales('p1');

    const state = useScaleStore.getState();
    expect(state.completedError).toContain('500');
    expect(state.isLoadingCompleted).toBe(false);
    expect(state.completedScales).toHaveLength(1);
    expect(state.completedScales[0].task_id).toBe('t1');
  });

  it('切换患者立即清空旧患者数据，并丢弃在途的旧患者响应', async () => {
    let resolveFetch: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/scale/pending/p1')) return pending;
      return jsonResponse([]);
    });

    const { useScaleStore } = await loadStore();
    useScaleStore.getState().setPatient('p1');
    const loading = useScaleStore.getState().fetchPendingScales('p1');

    useScaleStore.getState().setPatient('p2');
    resolveFetch(jsonResponse([pendingTask('old-task')]));
    await loading;

    const state = useScaleStore.getState();
    expect(state.patientId).toBe('p2');
    expect(state.pendingScales).toEqual([]);
    expect(state.completedScales).toEqual([]);
    expect(state.isLoading).toBe(false);
  });

  it('新患者通过 fetch 切换时同样清空旧列表；clearAll 重置全部状态', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/scale/pending/p1')) return jsonResponse([pendingTask('t1')]);
      if (url.includes('/scale/results/by-patient/p1')) return jsonResponse([serverScaleRecord('t0')]);
      if (url.includes('/scale/pending/p2')) return jsonResponse([pendingTask('t2', 'MBI')]);
      if (url.includes('/scale/results/by-patient/p2')) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    const { useScaleStore } = await loadStore();
    await useScaleStore.getState().fetchPendingScales('p1');
    await useScaleStore.getState().fetchCompletedScales('p1');
    expect(useScaleStore.getState().pendingScales).toHaveLength(1);
    expect(useScaleStore.getState().completedScales).toHaveLength(1);

    await useScaleStore.getState().fetchPendingScales('p2');
    let state = useScaleStore.getState();
    expect(state.patientId).toBe('p2');
    expect(state.pendingScales.map((task) => task.task_id)).toEqual(['t2']);
    // 旧患者已完成列表已清空（尚未为新患者拉取）
    expect(state.completedScales).toEqual([]);

    await useScaleStore.getState().fetchCompletedScales('p2');
    expect(useScaleStore.getState().completedScales).toEqual([]);

    useScaleStore.getState().clearAll();
    state = useScaleStore.getState();
    expect(state.patientId).toBeNull();
    expect(state.pendingScales).toEqual([]);
    expect(state.completedScales).toEqual([]);
    expect(state.error).toBeNull();
    expect(state.completedError).toBeNull();
  });

  it('404 视为空列表（新患者没有待填/已完成量表时不报错）', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ detail: 'not found' }, 404));

    const { useScaleStore } = await loadStore();
    await useScaleStore.getState().fetchPendingScales('p-new');
    await useScaleStore.getState().fetchCompletedScales('p-new');

    const state = useScaleStore.getState();
    expect(state.pendingScales).toEqual([]);
    expect(state.completedScales).toEqual([]);
    expect(state.error).toBeNull();
    expect(state.completedError).toBeNull();
    expect(state.isLoading).toBe(false);
    expect(state.isLoadingCompleted).toBe(false);
  });
});
