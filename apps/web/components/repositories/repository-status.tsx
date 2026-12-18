"use client";

import { Badge } from "@/components/ui/badge";
import {
  PHASE_LABELS,
  STATUS_LABELS,
  type ImportSummary,
  type RepositoryDisplayStatus,
} from "@/lib/repository-client";

const STATUS_VARIANTS = {
  pending: "info",
  importing: "info",
  ready: "success",
  failed: "destructive",
  cancelled: "offline",
  deleting: "warning",
} as const;

export function RepositoryStatusBadge({
  status,
}: {
  status: RepositoryDisplayStatus;
}) {
  return (
    <Badge variant={STATUS_VARIANTS[status]}>{STATUS_LABELS[status]}</Badge>
  );
}

export function ImportProgress({
  importSummary,
}: {
  importSummary: ImportSummary;
}) {
  const percent = Math.max(
    0,
    Math.min(100, Math.round(importSummary.progressPercent)),
  );
  const label =
    importSummary.status === "cancel_requested"
      ? "Cancelling…"
      : PHASE_LABELS[importSummary.phase];
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="text-foreground">{label}</span>
        <span className="tabular-nums text-muted-foreground">{percent}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={`Import progress: ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300"
          style={{ width: `${percent}%` }}
        />
      </div>
      {importSummary.attempt > 1 ? (
        <p className="text-xs text-muted-foreground">
          Attempt {importSummary.attempt} of {importSummary.maxAttempts}
        </p>
      ) : null}
    </div>
  );
}
