import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { QuickLaunchApp } from './QuickLaunchApp.js';
import './styles/globals.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary title="Router-Agent 快捷输入框异常">
      <QuickLaunchApp />
    </ErrorBoundary>
  </StrictMode>,
);
