import type { MessageKey } from "@/lib/i18n/types";
import type { SessionHealthComponentKey, SessionHealthReasonKey } from "@/lib/session-health";

export const COMPONENT_LABEL_KEYS: Record<SessionHealthComponentKey, MessageKey> = {
  cache: "sessionHealth.cache",
  cost: "sessionHealth.cost",
  context: "sessionHealth.context",
  uncached: "sessionHealth.uncached",
};

export const REASON_LABEL_KEYS: Record<SessionHealthReasonKey, MessageKey> = {
  contextCritical: "sessionHealth.reason.contextCritical",
  contextHigh: "sessionHealth.reason.contextHigh",
  costAnomaly: "sessionHealth.reason.costAnomaly",
  unitCostHigh: "sessionHealth.reason.unitCostHigh",
  lowScore: "sessionHealth.reason.lowScore",
};
