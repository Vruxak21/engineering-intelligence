"use client";

import Link from "next/link";
import { ArrowRight, RotateCw } from "lucide-react";
import { useSystemStatus } from "@/components/system/status-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { cn } from "@/lib/utils";

function formatCheckedTime(iso: string | null): string {
  if (!iso) return "Not checked yet";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function OverviewReadinessCard() {
  const {
    snapshot,
    isChecking,
    lastCheckedAt,
    errorMessage,
    refreshNow,
    view,
  } = useSystemStatus();

  return (
    <Card className="flex flex-col justify-between">
      <div>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle>Local environment</CardTitle>
              <CardDescription className="mt-1">
                Results of the most recent local diagnostic check.
              </CardDescription>
            </div>
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => void refreshNow()}
              aria-busy={isChecking}
              aria-label="Refresh environment status"
            >
              <RotateCw
                aria-hidden="true"
                className={cn(
                  "h-3.5 w-3.5",
                  isChecking && "animate-spin motion-reduce:animate-none",
                )}
              />
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
            <span className="text-xs font-medium text-muted-foreground">
              Summary
            </span>
            <StatusIndicator
              status={view.summary.status}
              label={view.summary.label}
            />
          </div>

          {!snapshot && isChecking ? (
            <div className="space-y-2 py-1" aria-label="Loading status rows">
              <Skeleton className="h-7 w-full" />
              <Skeleton className="h-7 w-full" />
              <Skeleton className="h-7 w-full" />
              <Skeleton className="h-7 w-full" />
            </div>
          ) : (
            <dl className="divide-y divide-border text-[13px]">
              <div className="flex items-center justify-between gap-2 py-2">
                <dt className="text-muted-foreground">API service</dt>
                <dd>
                  <StatusIndicator
                    status={view.api.status}
                    label={view.api.label}
                    compact
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2">
                <dt className="text-muted-foreground">Core database & queue</dt>
                <dd>
                  <StatusIndicator
                    status={view.core.status}
                    label={view.core.label}
                    compact
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2">
                <dt className="text-muted-foreground">Background worker</dt>
                <dd>
                  <StatusIndicator
                    status={view.worker.status}
                    label={view.worker.label}
                    compact
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2">
                <dt className="text-muted-foreground">Optional local AI</dt>
                <dd>
                  <StatusIndicator
                    status={view.ai.status}
                    label={view.ai.label}
                    compact
                  />
                </dd>
              </div>
            </dl>
          )}

          {errorMessage ? (
            <p className="text-xs text-destructive-text" role="alert">
              {errorMessage}
            </p>
          ) : null}
        </CardContent>
      </div>

      <CardFooter className="text-xs text-muted-foreground">
        <span className="font-mono tabular-nums">
          {view.lastKnown ? "Last known" : "Checked"}:{" "}
          {formatCheckedTime(lastCheckedAt)}
        </span>
        <Link
          href="/status"
          className="inline-flex items-center gap-1 font-medium text-primary-text hover:underline"
        >
          <span>Diagnostics</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </CardFooter>
    </Card>
  );
}
