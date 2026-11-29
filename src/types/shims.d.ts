// Minimal ambient declarations so the project type-checks without @types packages.

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const chrome: any;
declare const browser: any;
declare const GM: any;
declare function GM_xmlhttpRequest(details: any): any;
declare function GM_getValue(key: string, def?: any): any;
declare function GM_setValue(key: string, value: any): void;
declare function GM_registerMenuCommand(name: string, fn: () => void): void;
declare const GM_info: any;

/** Injected at build time by esbuild `define`. */
declare const __PLATFORM__: 'extension' | 'userscript';
declare const __VERSION__: string;
declare const __WORKER_SOURCE__: string;

declare module 'react' {
  export type ReactNode = any;
  export type Key = string | number;
  export type CSSProperties = { [k: string]: string | number | undefined };
  export type FC<P = {}> = (props: P & { children?: ReactNode; key?: Key }) => any;
  export type Dispatch<A> = (value: A) => void;
  export type SetStateAction<S> = S | ((prev: S) => S);
  export interface MutableRefObject<T> { current: T }
  export function useState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function useRef<T>(initial: T): MutableRefObject<T>;
  export function useMemo<T>(factory: () => T, deps: readonly unknown[]): T;
  export function useCallback<T extends (...args: any[]) => any>(fn: T, deps: readonly unknown[]): T;
  export function useSyncExternalStore<T>(subscribe: (cb: () => void) => () => void, getSnapshot: () => T): T;
  export function useReducer<S, A>(reducer: (s: S, a: A) => S, init: S): [S, Dispatch<A>];
  export function useId(): string;
  export function memo<T>(component: T): T;
  export function createContext<T>(value: T): any;
  export function useContext<T>(ctx: any): T;
  export const Fragment: any;
  export function forwardRef(render: (props: any, ref: any) => any): any;
  const React: any;
  export default React;
}
declare module 'react/jsx-runtime' {
  export const jsx: any;
  export const jsxs: any;
  export const Fragment: any;
}
declare module 'react-dom/client' {
  export function createRoot(el: Element | DocumentFragment): { render(node: any): void; unmount(): void };
}
declare module 'react-dom' {
  export function flushSync(fn: () => void): void;
  export function createPortal(children: any, container: Element | DocumentFragment): any;
}
declare module 'react-icons/lu';

declare namespace JSX {
  interface IntrinsicElements { [elemName: string]: any }
  interface Element { }
  interface ElementChildrenAttribute { children: {} }
  interface IntrinsicAttributes { key?: string | number }
}
