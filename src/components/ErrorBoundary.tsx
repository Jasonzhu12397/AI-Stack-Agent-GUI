import React from 'react';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  scopeLabel?: string;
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
      return (
        <div className="min-h-[320px] w-full flex items-center justify-center p-6 bg-slate-950 text-slate-100">
          <div className="max-w-lg w-full rounded-xl border border-rose-900/60 bg-slate-900/90 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-rose-950/80 text-rose-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-white">
                  {this.props.scopeLabel ? `${this.props.scopeLabel} 页面恢复` : '工作区渲染异常恢复'}
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  系统已拦截运行时异常以防止白屏。错误摘要：{this.state.errorMessage}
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
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>重新加载视图</span>
              </button>
              {this.props.onResetView && (
                <button
                  type="button"
                  onClick={() => {
                    this.handleRetry();
                    this.props.onResetView?.();
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>返回对话工作区</span>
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
