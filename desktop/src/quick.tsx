import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QuickLaunchApp } from './QuickLaunchApp.js';
import './styles/globals.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QuickLaunchApp />
  </StrictMode>,
);
