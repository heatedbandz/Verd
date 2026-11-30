// The parts of Sentry that Verd uses, and nothing else (no replays, no tracing, no feedback widget), so the file
// that loads when an error report is switched on stays small. errors.js loads this.
export { BrowserClient, makeFetchTransport, defaultStackParser, getCurrentScope, captureException, globalHandlersIntegration,
  linkedErrorsIntegration, dedupeIntegration, browserApiErrorsIntegration, functionToStringIntegration, eventFiltersIntegration } from "@sentry/browser";
