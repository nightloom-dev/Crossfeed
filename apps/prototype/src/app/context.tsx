/**
 * The prototype's state for every component: where it is (the route), in which
 * language, which scenario, what the participant has done (the session), and the clock.
 */
import { type Locale, negotiateLocale } from "@ballast/copy";
import { I18nContext as SharedI18n } from "@ballast/ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
} from "react";
import { DATA } from "../data/scenarios.generated.js";
import type { PrototypeData, Scenario } from "../model/data.js";
import { createI18n, type I18n } from "./i18n.js";
import { formatRoute, parseRoute, type Route } from "./route.js";
import { clockOf, reduce, type Session, type SessionEvent, startSession } from "./session.js";

interface Prototype {
  readonly route: Route;
  /** Goes to `change` applied to the current route: a new entry in the browser's history. */
  navigate(change: Partial<Route>): void;
  readonly data: PrototypeData;
  readonly scenario: Scenario;
  readonly session: Session;
  dispatch(event: SessionEvent): void;
  /** Starts the scenario again: a new session, and every screen's own state reset. */
  restart(): void;
  /** How many times the scenario was started again: a key for state that restarts with it. */
  readonly run: number;
  /** The prototype's clock now, in milliseconds. */
  now(): number;
}

const PrototypeContext = createContext<Prototype | null>(null);
const I18nContext = createContext<I18n | null>(null);

function readRoute(): Route {
  return parseRoute(window.location.hash);
}

function readerLocale(): Locale {
  return negotiateLocale(navigator.languages);
}

interface Store {
  readonly scenario: Route["scenario"];
  readonly run: number;
  readonly session: Session;
}

export function PrototypeProvider({ children }: { readonly children: ReactNode }) {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const onHashChange = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const scenario = DATA.scenarios[route.scenario];
  const [store, setStore] = useState<Store>(() => ({
    scenario: route.scenario,
    run: 0,
    session: startSession(scenario.settings.mode, Date.now()),
  }));
  // Another scenario is another session: derived from the route while rendering.
  let current = store;
  if (store.scenario !== route.scenario) {
    current = {
      scenario: route.scenario,
      run: store.run + 1,
      session: startSession(scenario.settings.mode, Date.now()),
    };
    setStore(current);
  }

  const dispatch = useCallback(
    (event: SessionEvent) => setStore((s) => ({ ...s, session: reduce(s.session, event) })),
    [],
  );
  const restart = useCallback(
    () =>
      setStore((s) => ({
        ...s,
        run: s.run + 1,
        session: startSession(DATA.scenarios[s.scenario].settings.mode, Date.now()),
      })),
    [],
  );
  const navigate = useCallback((change: Partial<Route>) => {
    window.location.hash = formatRoute({ ...readRoute(), ...change });
  }, []);

  // A pending change takes effect when its time comes, as the bot would apply it.
  const hasPending = current.session.pending !== null;
  useEffect(() => {
    if (!hasPending) {
      return undefined;
    }
    const timer = window.setInterval(() => dispatch({ type: "ticked", at: Date.now() }), 1_000);
    return () => window.clearInterval(timer);
  }, [hasPending, dispatch]);

  const { session, run } = current;
  const value = useMemo<Prototype>(
    () => ({
      route,
      navigate,
      data: DATA,
      scenario,
      session,
      dispatch,
      restart,
      run,
      now: () => clockOf(session, Date.now()),
    }),
    [route, navigate, scenario, session, dispatch, restart, run],
  );

  const locale = route.lang ?? readerLocale();
  const i18n = useMemo(() => createI18n(locale), [locale]);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    const root = document.documentElement;
    if (route.theme === null) {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", route.theme);
    }
  }, [route.theme]);

  return (
    <PrototypeContext.Provider value={value}>
      <SharedI18n.Provider value={i18n}>
        <I18nContext.Provider value={i18n}>{children}</I18nContext.Provider>
      </SharedI18n.Provider>
    </PrototypeContext.Provider>
  );
}

export function usePrototype(): Prototype {
  const value = useContext(PrototypeContext);
  if (value === null) {
    throw new Error("usePrototype outside PrototypeProvider");
  }
  return value;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (value === null) {
    throw new Error("useI18n outside PrototypeProvider");
  }
  return value;
}

/** The prototype's clock, read again every `interval` milliseconds. */
export function useNow(interval = 1_000): number {
  const { now } = usePrototype();
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = window.setInterval(tick, interval);
    return () => window.clearInterval(timer);
  }, [interval]);
  return now();
}
