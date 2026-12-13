import { TraceRoot, startSpan, type Span } from "@traceroot-ai/traceroot";

/** Deliberately manual instrumentation: no model prompts, DOM, account details, URLs, or credentials. */
export class PartnerTracing {
  constructor(apiKey?: string) {
    if (apiKey && !TraceRoot.isInitialized()) TraceRoot.initialize({ apiKey, instrumentModules: {},
      exportSpan: span => span.name.startsWith("pixie."),
      redact: attributes => Object.fromEntries(Object.entries(attributes).filter(([key]) =>
        key.startsWith("pixie.") || key.startsWith("traceroot.") || key === "service.name")) });
  }
  get configured() { return TraceRoot.isTracingActive(); }
  start(stage: string, parent?: Span) {
    return this.configured ? startSpan({ name: `pixie.${stage}`, parent, attributes: { "pixie.workflow": "pge-read-only" } }) : undefined;
  }
  async flush() { if (this.configured) await TraceRoot.flush(); }
}
