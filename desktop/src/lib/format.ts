export function formatRelativeTime(iso: string, now = Date.now()): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const diffMs = Math.max(0, now - ts);
  const secs = Math.floor(diffMs / 1000);
  if (secs < 45) return '刚刚';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

export function getConfidenceTone(score: number): {
  barClass: string;
  textClass: string;
  badgeClass: string;
  label: string;
} {
  if (score >= 0.85) {
    return {
      barClass: 'from-emerald-400 to-cyan-400',
      textClass: 'text-emerald-300',
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
      label: '高置信',
    };
  }
  if (score >= 0.7) {
    return {
      barClass: 'from-amber-400 to-yellow-300',
      textClass: 'text-amber-300',
      badgeClass: 'bg-amber-500/15 text-amber-300 border-amber-500/25',
      label: '中置信',
    };
  }
  return {
    barClass: 'from-rose-500 to-amber-400',
    textClass: 'text-rose-300',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
    label: '需确认',
  };
}

export function getAdapterDisplayName(adapter?: string): string {
  switch (adapter) {
    case 'pi':
      return 'Pi';
    case 'antigravity':
      return 'Antigravity CLI';
    case 'claude-code':
      return 'Claude Code';
    case 'codex':
      return 'Codex CLI';
    case 'custom':
      return 'Custom CLI';
    default:
      return adapter || 'Agent';
  }
}

export function getActionLabel(action: 'reuse' | 'new' | 'carry_over' | 'clarify'): {
  text: string;
  className: string;
} {
  switch (action) {
    case 'reuse':
      return {
        text: '复用会话',
        className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/25',
      };
    case 'carry_over':
      return {
        text: '带摘要延续',
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/25',
      };
    case 'new':
      return {
        text: '新建会话',
        className: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/25',
      };
    default:
      return {
        text: '待确认',
        className: 'bg-rose-500/15 text-rose-300 border-rose-500/25',
      };
  }
}
