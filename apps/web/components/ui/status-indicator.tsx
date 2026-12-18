import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  Loader2,
  MinusCircle,
  XCircle,
} from "lucide-react";
import type { SemanticStatus } from "@/lib/status-types";
import { cn } from "@/lib/utils";

const STATUS_CONFIG: Record<
  SemanticStatus,
  {
    defaultLabel: string;
    containerClass: string;
    dotClass: string;
    Icon: typeof CheckCircle2;
    spin?: boolean;
  }
> = {
  available: {
    defaultLabel: "Available",
    containerClass:
      "border-success/30 bg-success-surface text-success-foreground",
    dotClass: "bg-success",
    Icon: CheckCircle2,
  },
  unavailable: {
    defaultLabel: "Unavailable",
    containerClass:
      "border-destructive/30 bg-destructive-surface text-destructive-text",
    dotClass: "bg-destructive",
    Icon: XCircle,
  },
  degraded: {
    defaultLabel: "Degraded",
    containerClass:
      "border-warning/35 bg-warning-surface text-warning-foreground",
    dotClass: "bg-warning",
    Icon: AlertTriangle,
  },
  unknown: {
    defaultLabel: "Unknown",
    containerClass: "border-border bg-offline-surface text-offline-foreground",
    dotClass: "bg-offline",
    Icon: HelpCircle,
  },
  checking: {
    defaultLabel: "Checking",
    containerClass: "border-info/30 bg-info-surface text-info-foreground",
    dotClass: "bg-info",
    Icon: Loader2,
    spin: true,
  },
  not_configured: {
    defaultLabel: "Not configured",
    containerClass: "border-border bg-offline-surface text-offline-foreground",
    dotClass: "bg-offline",
    Icon: MinusCircle,
  },
  stale: {
    defaultLabel: "Stale",
    containerClass:
      "border-warning/35 bg-warning-surface text-warning-foreground",
    dotClass: "bg-warning",
    Icon: Clock,
  },
};

export interface StatusIndicatorProps {
  status: SemanticStatus;
  label?: string;
  compact?: boolean;
  className?: string;
}

export function StatusIndicator({
  status,
  label,
  compact = false,
  className,
}: StatusIndicatorProps) {
  const config = STATUS_CONFIG[status];
  const displayLabel = label ?? config.defaultLabel;
  const Icon = config.Icon;

  if (compact) {
    return (
      <span
        data-status={status}
        className={cn(
          "inline-flex items-center gap-1.5 text-xs font-medium text-foreground",
          className,
        )}
      >
        <span
          aria-hidden="true"
          className={cn("h-2 w-2 shrink-0 rounded-full", config.dotClass)}
        />
        <span>{displayLabel}</span>
      </span>
    );
  }

  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        config.containerClass,
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          config.spin && "animate-spin motion-reduce:animate-none",
        )}
      />
      <span>{displayLabel}</span>
    </span>
  );
}
