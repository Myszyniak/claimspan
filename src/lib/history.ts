export interface HistoryState<T> {
  past: T[];
  future: T[];
}

export interface HistoryStep<T> {
  state: HistoryState<T>;
  target: T | null;
}

export function emptyHistory<T>(): HistoryState<T> {
  return { past: [], future: [] };
}

export function checkpointHistory<T>(state: HistoryState<T>, snapshot: T, limit = 20): HistoryState<T> {
  return { past: [...state.past, snapshot].slice(-limit), future: [] };
}

export function undoHistory<T>(state: HistoryState<T>, current: T, limit = 20): HistoryStep<T> {
  const target = state.past.at(-1) ?? null;
  if (!target) return { state, target: null };
  return {
    target,
    state: {
      past: state.past.slice(0, -1),
      future: [...state.future, current].slice(-limit)
    }
  };
}

export function redoHistory<T>(state: HistoryState<T>, current: T, limit = 20): HistoryStep<T> {
  const target = state.future.at(-1) ?? null;
  if (!target) return { state, target: null };
  return {
    target,
    state: {
      past: [...state.past, current].slice(-limit),
      future: state.future.slice(0, -1)
    }
  };
}
