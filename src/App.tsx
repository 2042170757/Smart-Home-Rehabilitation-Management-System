import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { LoginPage } from './pages/LoginPage';
import { ChatPage } from './pages/ChatPage';
import { PrescriptionsPage } from './pages/PrescriptionsPage';
import { ResultPage } from './pages/ResultPage';
import { TrackingPage } from './pages/TrackingPage';
import { ScalesPage } from './pages/ScalesPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { AssessmentPage } from './pages/assessment/AssessmentPage';
import { ReportsPage } from './pages/reports/ReportsPage';
import { DataCenterPage } from './pages/data-center/DataCenterPage';
import { useChatbotStore } from './chatbot/store/useChatbotStore';
import { useAgentStore } from './chatbot/store/useAgentStore';
import { useScaleStore } from './chatbot/store/useScaleStore';
import { useTrackingStore } from './tracking/store/useTrackingStore';
import { useChildContextStore } from './context';

function App() {
  const patientId = useChatbotStore((s) => s.patientId);
  const patientName = useChatbotStore((s) => s.patientName);

  // 会话协调：登录 / 刷新恢复 / 切换患者时，把 chatbot、agent、tracking、scale、childContext
  // 同步到同一个患者身份上，避免路由守卫可用但打卡/量表仍绑定旧患者或未绑定。
  useEffect(() => {
    // 读取最新 store（不使用闭包旧值）：登录页挂载时会重置身份，不能让旧闭包把患者“恢复”回来
    const chat = useChatbotStore.getState();
    if (chat.patientId !== patientId || chat.patientName !== patientName) return;

    const agent = useAgentStore.getState();

    if (!patientId) {
      // 兜底恢复：chatbot store 为空但 agent store 仍保留患者身份（旧版本升级/部分缓存丢失）
      if (agent.patientId && agent.patientName) {
        chat.setPatient(agent.patientId, agent.patientName, {
          age: agent.patientAge,
          sex: agent.patientSex,
          sessionId: agent.patientSessionId,
        });
      }
      return;
    }

    const name = chat.patientName;
    const age = typeof chat.answers.age === 'number' ? chat.answers.age : null;
    const genderLabel = typeof chat.answers.gender === 'string' ? chat.answers.gender : null;
    const sex = genderLabel === '男' ? 'male' : genderLabel === '女' ? 'female' : null;
    const sessionId =
      typeof chat.answers.screening_session_id === 'string'
        ? chat.answers.screening_session_id
        : null;

    // 1) 绑定追踪 store 并拉取服务端历史打卡（同一天去重，本地新提交优先）
    useTrackingStore.getState().setPatient(patientId, name);
    void useTrackingStore.getState().loadHistory(patientId);

    // 2) 绑定量表 store 并预取待填 + 已完成列表
    useScaleStore.getState().setPatient(patientId);
    void useScaleStore.getState().fetchPendingScales(patientId);
    void useScaleStore.getState().fetchCompletedScales(patientId);

    // 3) 与 agent store 初始化时序协调
    //    - 已有消息或正在首次问候（isBotTyping）→ 视为已初始化，只补健康检查/提醒
    //    - 刷新恰好发生在欢迎消息写入前（messages 为空且未在 typing）→ 重新初始化
    const agentReadyForPatient =
      agent.patientId === patientId && (agent.messages.length > 0 || agent.isBotTyping);
    if (agentReadyForPatient) {
      // 刷新后 agent 已从 localStorage 恢复；补做健康检查（llmAvailable 不持久化）与随访提醒
      void agent.checkLLMStatus();
      agent.checkDueReminders();

      // chatbot store 未持久化 answers：从 agent 恢复年龄/性别/会话，避免刷新后头部信息丢失
      const agentGender = agent.patientSex === 'male' ? '男' : agent.patientSex === 'female' ? '女' : undefined;
      if (
        (agent.patientAge != null && chat.answers.age == null) ||
        (agentGender && chat.answers.gender == null) ||
        (agent.patientSessionId && chat.answers.screening_session_id == null)
      ) {
        useChatbotStore.setState((state) => ({
          answers: {
            ...state.answers,
            ...(agent.patientAge != null ? { age: agent.patientAge } : {}),
            ...(agentGender ? { gender: agentGender } : {}),
            ...(agent.patientSessionId ? { screening_session_id: agent.patientSessionId } : {}),
          },
        }));
      }

      // 确保 ChildContext 身份与当前患者一致（记忆/评估注入不串号）
      const identity = useChildContextStore.getState().context.identity;
      if (identity.patientId !== patientId) {
        useChildContextStore.getState().initialize(
          patientId,
          name,
          agent.patientAge ?? age,
          agent.patientSex ?? sex,
          agent.patientSessionId ?? sessionId,
        );
      }
    } else {
      // agent 尚未为该患者初始化（首次登录已由 setPatient 触发；此处兜底）
      agent.initWithPatient(patientId, name, age, sex, sessionId);
    }
  }, [patientId, patientName]);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<LoginPage />} />
        <Route
          path="/chat"
          element={patientId ? <ChatPage /> : <Navigate to="/" />}
        />
        <Route
          path="/prescriptions"
          element={patientId ? <PrescriptionsPage /> : <Navigate to="/" />}
        />
        <Route
          path="/result"
          element={patientId ? <ResultPage /> : <Navigate to="/" />}
        />
        <Route
          path="/tracking"
          element={patientId ? <TrackingPage /> : <Navigate to="/" />}
        />
        <Route
          path="/scales"
          element={patientId ? <ScalesPage /> : <Navigate to="/" />}
        />
        {/* 康复工作台路由 */}
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/assessment" element={<AssessmentPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/data-center" element={<DataCenterPage />} />
        {/* 404 catch-all */}
        <Route path="*" element={<Navigate to={patientId ? '/chat' : '/'} replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;
