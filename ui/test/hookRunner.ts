// A hook drawn as React would draw it, with no DOM: state, refs, memos, external stores, and effects that run after each
// draw whose dependencies changed. For `vi.doMock("react", () => hooks)`, then `run(() => useSomething())`.

type Deps = readonly unknown[] | undefined;
type Slot = { value?: unknown; deps?: Deps; cleanup?: (() => void) | void };

let slots: Slot[] = [];
let at = 0;
let redraw: () => void = () => undefined;
let effects: (() => void)[] = [];

const changedDeps = (before: Deps, after: Deps) => before === undefined || after === undefined || before.length !== after.length || before.some((dep, i) => !Object.is(dep, after[i]));

function slot(): Slot {
  slots[at] ??= {};
  return slots[at++]!;
}

function useMemo<T>(make: () => T, deps: Deps): T {
  const held = slot();
  if (!("value" in held) || changedDeps(held.deps, deps)) {
    held.value = make();
    held.deps = deps;
  }
  return held.value as T;
}

function useEffect(effect: () => (() => void) | void, deps?: Deps): void {
  const held = slot();
  if ("deps" in held && !changedDeps(held.deps, deps)) return;
  held.deps = deps;
  effects.push(() => {
    held.cleanup?.();
    held.cleanup = effect();
  });
}

export const hooks = {
  useState<T>(initial: T | (() => T)) {
    const held = slot();
    if (!("value" in held)) held.value = typeof initial === "function" ? (initial as () => T)() : initial;
    const set = (next: T | ((previous: T) => T)) => {
      const value = typeof next === "function" ? (next as (previous: T) => T)(held.value as T) : next;
      if (Object.is(value, held.value)) return;
      held.value = value;
      redraw();
    };
    return [held.value as T, set] as const;
  },
  useRef<T>(initial: T) {
    return useMemo(() => ({ current: initial }), []);
  },
  useMemo,
  useCallback: <T>(callback: T, deps: Deps) => useMemo(() => callback, deps),
  useEffect,
  useLayoutEffect: useEffect,
  useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, get: () => T): T {
    const held = slot();
    if (!("cleanup" in held)) held.cleanup = subscribe(() => redraw());
    return get();
  },
  createContext: <T>(value: T) => ({ _currentValue: value, Provider: null, Consumer: null }),
};

/** Draws `hook` and again whenever its state changes, and gives what its latest draw answered. */
export function run<T>(hook: () => T): { readonly current: () => T; readonly unmount: () => void } {
  slots = [];
  let latest!: T;
  const draw = () => {
    at = 0;
    effects = [];
    latest = hook();
    for (const effect of effects) effect();
  };
  redraw = () => queueMicrotask(draw);
  draw();
  return {
    current: () => latest,
    unmount: () => {
      for (const held of slots) held.cleanup?.();
      redraw = () => undefined;
    },
  };
}
