import React from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
  language?: 'zh' | 'en';
  onResetView?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  diagnosticId: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      diagnosticId: '',
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error.',
      diagnosticId: `err_${Date.now().toString(36)}`,
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error(`[ErrorBoundary:${this.props.scopeLabel || 'App'}]`, error, info.componentStack);
  }

  handleRetry = () => {
    this.setState({ hasError: false, errorMessage: '', diagnosticId: '' });
  };

  render() {
    if (this.state.hasError) {
      const lang =
        this.props.language ||
        (typeof window !== 'undefined' && window.localStorage.getItem('agent_studio_lang') === 'en' ? 'en' : 'zh');
      const isZh = lang === 'zh';

      return (
        <div className="min-h-[320px] w-full flex items-center justify-center p-6 bg-[#F5F7FA] text-slate-900">
          <div className="max-w-lg w-full rounded-xl border border-rose-200 bg-white p-6 space-y-4 shadow-sm">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-slate-900">
                  {this.props.scopeLabel
                    ? isZh
                      ? `${this.props.scopeLabel} 页面恢复`
                      : `${this.props.scopeLabel} View Recovery`
                    : isZh
                      ? '工作区渲染异常恢复'
                      : 'Workspace Render Recovery'}
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  {isZh
                    ? `系统已拦截运行时异常以防止白屏。错误摘要：${this.state.errorMessage}`
                    : `Runtime error intercepted to prevent a blank view. Summary: ${this.state.errorMessage}`}
                </p>
                <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-1.5">
                  Diagnostic ID: {this.state.diagnosticId}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={this.handleRetry}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#00A971] hover:bg-[#009463] text-white text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{isZh ? '重新加载视图' : 'Reload View'}</span>
              </button>
              {this.props.onResetView && (
                <button
                  type="button"
                  onClick={() => {
                    this.handleRetry();
                    this.props.onResetView?.();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>{isZh ? '返回对话工作区' : 'Back to Chat Workspace'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
