import { useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from './stores/authStore';
import { roleHome } from './lib/display';
import type { Role } from './types/auth';
import { LoginPage } from './pages/auth/LoginPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { PendingPage } from './pages/auth/PendingPage';
import { PatientHomePage } from './pages/patient/PatientHomePage';
import { PatientProfilePage } from './pages/patient/PatientProfilePage';
import { PatientClinicalPage } from './pages/patient/PatientClinicalPage';
import { PatientPlanPage } from './pages/patient/PatientPlanPage';
import { PatientHistoryPage } from './pages/patient/PatientHistoryPage';
import { PatientMessagesPage } from './pages/patient/PatientMessagesPage';
import { MedicalHomePage } from './pages/medical/MedicalHomePage';
import { MedicalPatientsPage } from './pages/medical/MedicalPatientsPage';
import { MedicalPatientDetailPage } from './pages/medical/MedicalPatientDetailPage';
import { MedicalPatientPlansPage } from './pages/medical/MedicalPatientPlansPage';
import { MedicalPlanPage } from './pages/medical/MedicalPlanPage';
import { MedicalPatientFeedbackPage } from './pages/medical/MedicalPatientFeedbackPage';
import { MedicalFollowupsPage } from './pages/medical/MedicalFollowupsPage';
import { MedicalFollowupDetailPage } from './pages/medical/MedicalFollowupDetailPage';
import { MedicalPatientStagePage } from './pages/medical/MedicalPatientStagePage';
import { MedicalSnapshotPage } from './pages/medical/MedicalSnapshotPage';
import { AdminConfigPage } from './pages/admin/AdminConfigPage';
import { AdminAccountsPage } from './pages/admin/AdminAccountsPage';
import { BrandMark } from './components/BrandMark';

function FullScreenLoading() {
  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-4 bg-[var(--bg-page)]">
      <BrandMark size="md" />
      <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <Loader2 size={16} className="animate-spin text-[var(--color-primary)]" />
        正在确认登录状态…
      </div>
    </div>
  );
}

function RoleGate({ role, children }: { role: Role; children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const account = useAuthStore((s) => s.account);
  const patient = useAuthStore((s) => s.patient);
  const location = useLocation();
  if (status === 'idle' || status === 'loading') return <FullScreenLoading />;
  if (!account) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (account.role !== role) return <Navigate to={roleHome(account, patient)} replace />;
  return <>{children}</>;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const status = useAuthStore((s) => s.status);
  const account = useAuthStore((s) => s.account);
  const patient = useAuthStore((s) => s.patient);
  if (status === 'idle' || status === 'loading') return <FullScreenLoading />;
  if (account) return <Navigate to={roleHome(account, patient)} replace />;
  return <>{children}</>;
}

function RootRedirect() {
  const status = useAuthStore((s) => s.status);
  const account = useAuthStore((s) => s.account);
  const patient = useAuthStore((s) => s.patient);
  if (status === 'idle' || status === 'loading') return <FullScreenLoading />;
  if (!account) return <Navigate to="/login" replace />;
  return <Navigate to={roleHome(account, patient)} replace />;
}

function MedicalPlanRoute() {
  const location = useLocation();
  // 新建页与详情页共用同一组件；按路由 key 强制重建，避免沿用“新建”状态的 editing/notice。
  return <MedicalPlanPage key={location.pathname} />;
}

function AppRoutes() {
  const bootstrap = useAuthStore((s) => s.bootstrap);
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);
  useEffect(() => {
    const onUnauthorized = () => useAuthStore.getState().clearSession();
    window.addEventListener('jiakang:unauthorized', onUnauthorized);
    return () => window.removeEventListener('jiakang:unauthorized', onUnauthorized);
  }, []);

  return (
    <Routes>
      <Route path="/" element={<RootRedirect />} />
      <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
      <Route path="/register" element={<PublicOnly><RegisterPage /></PublicOnly>} />
      <Route path="/pending" element={<PendingPage />} />
      <Route path="/app/home" element={<RoleGate role="patient"><PatientHomePage /></RoleGate>} />
      <Route path="/app/profile" element={<RoleGate role="patient"><PatientProfilePage /></RoleGate>} />
      <Route path="/app/clinical" element={<RoleGate role="patient"><PatientClinicalPage /></RoleGate>} />
      <Route path="/app/plan" element={<RoleGate role="patient"><PatientPlanPage /></RoleGate>} />
      <Route path="/app/history" element={<RoleGate role="patient"><PatientHistoryPage /></RoleGate>} />
      <Route path="/app/messages" element={<RoleGate role="patient"><PatientMessagesPage /></RoleGate>} />
      <Route path="/workbench" element={<RoleGate role="medical"><MedicalHomePage /></RoleGate>} />
      <Route path="/workbench/patients" element={<RoleGate role="medical"><MedicalPatientsPage /></RoleGate>} />
      <Route path="/workbench/patients/:patientId" element={<RoleGate role="medical"><MedicalPatientDetailPage /></RoleGate>} />
      <Route path="/workbench/patients/:patientId/plans" element={<RoleGate role="medical"><MedicalPatientPlansPage /></RoleGate>} />
      <Route path="/workbench/patients/:patientId/plans/new" element={<RoleGate role="medical"><MedicalPlanRoute /></RoleGate>} />
      <Route path="/workbench/plans/:planId" element={<RoleGate role="medical"><MedicalPlanRoute /></RoleGate>} />
      <Route path="/workbench/patients/:patientId/feedback" element={<RoleGate role="medical"><MedicalPatientFeedbackPage /></RoleGate>} />
      <Route path="/workbench/followups" element={<RoleGate role="medical"><MedicalFollowupsPage /></RoleGate>} />
      <Route path="/workbench/followups/:followupId" element={<RoleGate role="medical"><MedicalFollowupDetailPage /></RoleGate>} />
      <Route path="/workbench/patients/:patientId/stage" element={<RoleGate role="medical"><MedicalPatientStagePage /></RoleGate>} />
      <Route path="/workbench/snapshots/:snapshotId" element={<RoleGate role="medical"><MedicalSnapshotPage /></RoleGate>} />
      <Route path="/admin" element={<RoleGate role="admin"><Navigate to="/admin/accounts" replace /></RoleGate>} />
      <Route path="/admin/accounts" element={<RoleGate role="admin"><AdminAccountsPage /></RoleGate>} />
      <Route path="/admin/config" element={<RoleGate role="admin"><AdminConfigPage /></RoleGate>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
