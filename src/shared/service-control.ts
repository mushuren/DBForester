import type { Settings } from "../core/config.js";

export interface ServiceActivity { pendingReview?:number; executing?: number; queued?: number; background?: number; tasks: number; requests: number; contexts: number; transactions: number; subscriptions: number; rssBytes: number }

export type ServiceRequest =
  | { type: "start"; settings: Settings }
  | { type: "activity"; id: number }
  | { type: "shutdown" };

export type ServiceMessage =
  | { type: "ready"; url: string; setupToken?: string }
  | ({ type: "activity"; id: number } & ServiceActivity)
  | { type: "draining"; executing: number }
  | { type: "failed"; message: string };
