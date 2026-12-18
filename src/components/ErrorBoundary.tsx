import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('页面渲染出错', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[var(--bg-page)] p-6">
          <div className="max-w-md w-full rounded-2xl border border-[var(--border-light)] bg-white p-8 text-center shadow-sm">
            <div className="w-12 h-12 rounded-2xl bg-[var(--color-danger-light)] text-[var(--color-danger)] flex items-center justify-center mx-auto mb-4 text-xl font-bold">
              !
            </div>
            <h1 className="text-lg font-bold text-[var(--text-primary)]">页面遇到了意外问题</h1>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              请刷新页面重试；若仍无法恢复，请返回登录页重新进入。
            </p>
            <button
              type="button"
              onClick={() => window.location.assign('/login')}
              className="mt-5 w-full h-10 rounded-xl bg-[var(--color-primary)] text-white text-sm font-semibold hover:opacity-95"
            >
              返回登录页
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default ErrorBoundary;
