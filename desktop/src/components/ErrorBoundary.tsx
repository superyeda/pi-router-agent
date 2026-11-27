import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Router-Agent renderer error:', error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[#0b0d12] p-6 text-zinc-100">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-[#141822] p-5 shadow-2xl">
          <h1 className="text-sm font-semibold text-rose-200">
            {this.props.title ?? 'Router-Agent 界面渲染异常'}
          </h1>
          <p className="mt-2 break-words rounded-lg bg-black/40 p-2.5 font-mono text-xs text-zinc-300">
            {error.message || '未知错误'}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
            >
              重新加载界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
