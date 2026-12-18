import * as React from "react";
import { AlertCircle, RotateCw } from "lucide-react";
import { Button } from "./button";
import { cn } from "@/lib/utils";

export interface ErrorStateProps {
  title: string;
  description: string;
  detail?: string;
  onRetry?: () => void;
  retryLabel?: string;
  isRetrying?: boolean;
  actions?: React.ReactNode;
  className?: string;
}

export function ErrorState({
  title,
  description,
  detail,
  onRetry,
  retryLabel = "Retry",
  isRetrying = false,
  actions,
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col gap-3 rounded-lg border border-destructive/35 bg-destructive-surface p-5 text-destructive-text",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="text-sm leading-relaxed text-foreground/90">
            {description}
          </p>
          {detail ? (
            <p className="font-mono text-xs text-muted-foreground">{detail}</p>
          ) : null}
        </div>
      </div>

      {onRetry || actions ? (
        <div className="flex flex-wrap items-center gap-2.5 pl-8">
          {onRetry ? (
            <Button
              variant="outline"
              size="sm"
              onClick={onRetry}
              disabled={isRetrying}
            >
              <RotateCw
                aria-hidden="true"
                className={cn(
                  "h-3.5 w-3.5",
                  isRetrying && "animate-spin motion-reduce:animate-none",
                )}
              />
              {isRetrying ? "Retrying…" : retryLabel}
            </Button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
