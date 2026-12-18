"use client";

import * as React from "react";
import {
  Activity,
  Cpu,
  Database,
  HardDrive,
  RotateCw,
  Server,
  Terminal,
} from "lucide-react";
import { useSystemStatus } from "@/components/system/status-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type { SemanticStatus } from "@/lib/status-types";
import { cn } from "@/lib/utils";

function formatTimestamp(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

interface CheckRowProps {
  label: string;
  detail: string;
  status: SemanticStatus;
  statusLabel: string;
  footnote?: string;
}

function CheckRow({
  label,
  detail,
  status,
  statusLabel,
  footnote,
}: CheckRowProps) {
  return (
    <div className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center">
      <div className="space-y-0.5">
        <p className="text-sm font-medium text-foreground">{label}</p>
        <p className="text-[13px] text-muted-foreground">{detail}</p>
        {footnote ? (
          <p className="text-xs text-muted-foreground">{footnote}</p>
        ) : null}
      </div>
      <div className="shrink-0">
        <StatusIndicator status={status} label={statusLabel} />
      </div>
    </div>
  );
}

export function StatusDashboard() {
  const {
    snapshot,
    isChecking,
    lastCheckedAt,
    lastAttemptAt,
    lastAttemptFailed,
    errorMessage,
    autoRefresh,
    setAutoRefresh,
    refreshNow,
    view,
  } = useSystemStatus();
  const { checks } = view;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
            System status
          </h1>
          <p className="text-sm text-muted-foreground">
            Local readiness diagnostics from the most recent check.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="rounded-md border border-border bg-card px-3 py-1.5 font-mono text-xs text-muted-foreground tabular-nums">
            {view.lastKnown ? "Last known" : "Last checked"}:{" "}
            {formatTimestamp(lastCheckedAt)}
          </div>

          <Button
            variant="outline"
            size="sm"
            role="switch"
            aria-checked={autoRefresh}
            onClick={() => setAutoRefresh(!autoRefresh)}
          >
            <span>Auto-refresh (30s): {autoRefresh ? "On" : "Off"}</span>
          </Button>

          <Button
            variant="default"
            size="sm"
            onClick={() => void refreshNow()}
            aria-busy={isChecking}
          >
            <RotateCw
              aria-hidden="true"
              className={cn(
                "h-3.5 w-3.5",
                isChecking && "animate-spin motion-reduce:animate-none",
              )}
            />
            <span>{isChecking ? "Checking…" : "Refresh checks"}</span>
          </Button>
        </div>
      </div>

      {view.lastKnown ? (
        <Alert variant="warning">
          <AlertTitle>Displayed status may be stale</AlertTitle>
          <AlertDescription>
            {lastAttemptFailed
              ? `${errorMessage ?? "The latest check failed."} Latest attempt at ${formatTimestamp(lastAttemptAt)}. Showing last-known results from ${formatTimestamp(lastCheckedAt)}.`
              : `No fresh readiness response has been confirmed in the last 60 seconds. Showing last-known results from ${formatTimestamp(lastCheckedAt)}.`}
          </AlertDescription>
        </Alert>
      ) : null}

      {!snapshot && isChecking ? (
        <Card aria-label="Loading diagnostics">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <StatusIndicator
                status="checking"
                label="Checking local services"
              />
            </CardTitle>
            <CardDescription>
              Probing local API liveness and infrastructure readiness.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </CardContent>
        </Card>
      ) : null}

      {!snapshot && !isChecking ? (
        <ErrorState
          title="Diagnostics endpoint could not be reached"
          description={
            errorMessage ??
            "The web status adapter could not collect local diagnostics."
          }
          onRetry={() => void refreshNow()}
          isRetrying={isChecking}
        />
      ) : null}

      {snapshot &&
      (view.condition === "unverified" ||
        view.condition === "inconsistent" ||
        view.condition === "configuration_error") ? (
        <ErrorState
          title={`${view.lastKnown ? "Last known: " : ""}${
            view.condition === "inconsistent"
              ? "Readiness evidence is inconsistent"
              : view.condition === "configuration_error"
                ? "Local API target is misconfigured"
                : "Current status unverified"
          }`}
          description={snapshot.message}
          detail="Capability details are marked unknown until a consistent response is received."
          onRetry={() => void refreshNow()}
          isRetrying={isChecking}
        />
      ) : null}

      {snapshot && view.condition === "api_unreachable" ? (
        <ErrorState
          title={`${view.lastKnown ? "Last known: " : ""}Local API process is offline`}
          description={snapshot.message}
          detail="Dependent checks are marked unknown while the API service is unreachable."
          onRetry={() => void refreshNow()}
          isRetrying={isChecking}
        />
      ) : null}

      {view.banner ? (
        <Alert
          variant={view.banner.variant}
          role={view.banner.variant === "destructive" ? "alert" : "status"}
        >
          <AlertTitle>{view.banner.title}</AlertTitle>
          <AlertDescription>{view.banner.description}</AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server
                  className="h-4 w-4 text-primary-text"
                  aria-hidden="true"
                />
                <CardTitle>Process, queue &amp; storage</CardTitle>
              </div>
              <Badge variant="outline">Required</Badge>
            </div>
            <CardDescription>
              Local API listener, background job queue and managed file storage.
              The worker heartbeat is reported but does not gate core readiness.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            <CheckRow
              label="API process"
              detail="Local Fastify HTTP liveness check"
              status={view.api.status}
              statusLabel={view.api.label}
            />
            <CheckRow
              label="Background queue"
              detail="PostgreSQL-backed pg-boss job persistence"
              status={checks.queue.status}
              statusLabel={checks.queue.label}
            />
            <CheckRow
              label="Local storage root"
              detail="Managed directory containment and write access"
              status={checks.storage.status}
              statusLabel={checks.storage.label}
            />
            <CheckRow
              label="Background worker (optional)"
              detail="Recent heartbeat recorded by a running worker"
              status={checks.worker.status}
              statusLabel={checks.worker.label}
              footnote="A recent heartbeat shows recent worker activity; it does not guarantee that future jobs will run. Queue readiness does not show that jobs are being consumed."
            />
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Database
                    className="h-4 w-4 text-primary-text"
                    aria-hidden="true"
                  />
                  <CardTitle>Database &amp; vector index</CardTitle>
                </div>
                <Badge variant="outline">Required</Badge>
              </div>
              <CardDescription>
                Local PostgreSQL 17 instance and vector similarity extension.
              </CardDescription>
            </CardHeader>
            <CardContent className="divide-y divide-border">
              <CheckRow
                label="PostgreSQL connection"
                detail="Primary local database connectivity"
                status={checks.database.status}
                statusLabel={checks.database.label}
              />
              <CheckRow
                label="pgvector extension"
                detail="Vector extension availability and compatibility"
                status={checks.pgvector.status}
                statusLabel={checks.pgvector.label}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu
                    className="h-4 w-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <CardTitle>Optional local AI</CardTitle>
                </div>
                <Badge variant="secondary">Optional</Badge>
              </div>
              <CardDescription>
                Local Ollama service and configured models. Unavailability does
                not degrade core workspace readiness.
              </CardDescription>
            </CardHeader>
            <CardContent className="divide-y divide-border">
              <CheckRow
                label="Ollama runtime"
                detail="Local inference daemon reachability"
                status={checks.ollama.status}
                statusLabel={checks.ollama.label}
              />
              <CheckRow
                label="Chat model"
                detail="Configured local reasoning model availability"
                status={checks.chatModel.status}
                statusLabel={checks.chatModel.label}
              />
              <CheckRow
                label="Embedding model"
                detail="Configured local vector embedding model availability"
                status={checks.embeddingModel.status}
                statusLabel={checks.embeddingModel.label}
              />
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Terminal
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <CardTitle>Local startup reference</CardTitle>
          </div>
          <CardDescription>
            Standard development commands for starting or checking local
            services. Internal connection strings and credentials are never
            exposed here.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              {
                cmd: "pnpm infra:up",
                desc: "Start local PostgreSQL container",
                Icon: Database,
              },
              {
                cmd: "pnpm start:api",
                desc: "Run local Fastify API server",
                Icon: Server,
              },
              {
                cmd: "pnpm start:worker",
                desc: "Run background queue worker",
                Icon: Activity,
              },
              {
                cmd: "pnpm infra:smoke",
                desc: "Verify infrastructure smoke path",
                Icon: HardDrive,
              },
            ].map(({ cmd, desc, Icon }) => (
              <div
                key={cmd}
                className="rounded-md border border-border bg-muted/40 p-3"
              >
                <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Icon
                    className="h-3.5 w-3.5 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span>{desc}</span>
                </div>
                <code className="mt-1.5 block font-mono text-xs text-primary-text">
                  {cmd}
                </code>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
