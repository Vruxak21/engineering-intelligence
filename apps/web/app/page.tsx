import Link from "next/link";
import {
  Activity,
  Check,
  Clock,
  FolderGit2,
  SlidersHorizontal,
} from "lucide-react";
import { RevfolioMark } from "@/components/brand/revfolio-mark";
import { OverviewReadinessCard } from "@/components/system/overview-readiness-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PRODUCT_IDENTITY } from "@/lib/brand";

const AVAILABLE_NOW = [
  "Local-first workspace shell with light, dark and system appearance modes",
  "Live PostgreSQL, pgvector, background queue, storage and worker diagnostics",
  "Same-origin loopback status adapter with optional local AI visibility",
  "Public GitHub repository import with local snapshots and file discovery",
] as const;

const PLANNED_WORKFLOWS = [
  "Incremental code indexing of imported repository snapshots",
  "Evidence-grounded Q&A linking code, commits, documentation and decisions",
  "Architecture trace, symbol exploration and engineering memory",
] as const;

export default function HomePage() {
  return (
    <div className="space-y-6">
      <section aria-labelledby="overview-heading" className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-border bg-card shadow-xs">
            <RevfolioMark className="h-6 w-6 text-foreground" />
          </div>
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1
                id="overview-heading"
                className="text-[22px] font-semibold tracking-tight text-foreground"
              >
                {PRODUCT_IDENTITY.name}
              </h1>
              <Badge variant="secondary">
                {PRODUCT_IDENTITY.workspaceLabel}
              </Badge>
            </div>
            <p className="text-sm font-medium text-primary-text">
              {PRODUCT_IDENTITY.tagline}
            </p>
          </div>
        </div>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          {PRODUCT_IDENTITY.positioning}
        </p>
      </section>

      <EmptyState
        icon={<FolderGit2 className="h-5 w-5" aria-hidden="true" />}
        title="No repositories connected yet"
        description="Import a public GitHub repository to store a local snapshot and browse its files. Indexing and evidence-backed answers will build on these snapshots."
        actions={
          <>
            <Button asChild size="sm">
              <Link href="/repositories">
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Import a repository</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/status">
                <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Inspect system status</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link href="/settings">
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Workspace settings</span>
              </Link>
            </Button>
          </>
        }
        footer={
          <span>
            Running as a local instance. Verification covers only live
            infrastructure checks — no synthetic repository metrics are shown.
          </span>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Workspace scope</CardTitle>
            <CardDescription>
              What this local foundation supports right now alongside planned
              engineering intelligence workflows.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Available now
              </h3>
              <ul className="space-y-2 text-[13px] leading-relaxed text-foreground">
                {AVAILABLE_NOW.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Check
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success"
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Coming next
              </h3>
              <ul className="space-y-2 text-[13px] leading-relaxed text-muted-foreground">
                {PLANNED_WORKFLOWS.map((item) => (
                  <li key={item} className="flex items-start gap-2">
                    <Clock
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </CardContent>
        </Card>

        <OverviewReadinessCard />
      </div>
    </div>
  );
}
