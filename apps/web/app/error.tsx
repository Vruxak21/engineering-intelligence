"use client";

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/error-state";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="py-6">
      <ErrorState
        title="Something went wrong loading this view"
        description="An unexpected rendering error occurred in the local workspace."
        onRetry={reset}
        actions={
          <Button asChild variant="secondary" size="sm">
            <Link href="/">Return to Overview</Link>
          </Button>
        }
      />
    </div>
  );
}
