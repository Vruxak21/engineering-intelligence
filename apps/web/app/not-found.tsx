import Link from "next/link";
import { Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

export default function NotFound() {
  return (
    <div className="py-6">
      <EmptyState
        icon={<Compass className="h-5 w-5" aria-hidden="true" />}
        title="Page not found"
        description="The requested view does not exist in this Revfolio workspace yet. Return to Overview or inspect System status."
        actions={
          <>
            <Button asChild size="sm">
              <Link href="/">Return to Overview</Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/status">System status</Link>
            </Button>
          </>
        }
      />
    </div>
  );
}
