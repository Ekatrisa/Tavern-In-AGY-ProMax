import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppView } from './App';
import './styles.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class UiErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[TavernInAGY UI Crash]', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app-shell">
          <div className="card-box">
            <strong>TavernInAGY UI Render Error</strong>
            <div className="muted" style={{ marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {this.state.error.message || String(this.state.error)}
            </div>
            <button
              className="btn"
              style={{ marginTop: 10 }}
              onClick={() => this.setState({ error: null })}
            >
              Retry Render
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <UiErrorBoundary>
        <AppView />
      </UiErrorBoundary>
    </React.StrictMode>,
  );
}
