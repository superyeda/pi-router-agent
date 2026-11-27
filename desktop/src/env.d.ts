import type { RouterDesktopApi } from '../shared/ipc-types.js';

declare global {
  interface Window {
    routerDesktop: RouterDesktopApi;
  }
}

export {};
