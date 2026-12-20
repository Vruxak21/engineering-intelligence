"use client";

import * as React from "react";
import Link from "next/link";
import { ShieldCheck, SlidersHorizontal } from "lucide-react";
import { useSystemStatus } from "@/components/system/status-provider";
import { ThemeRadioCards } from "@/components/theme/theme-selector";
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
import { StatusIndicator } from "@/components/ui/status-indicator";
import {
  GitHubConnectionsCard,
  SessionCard,
} from "@/components/github/github-connections";
import { PRODUCT_IDENTITY } from "@/lib/brand";

export function SettingsView() {
  const { autoRefresh, setAutoRefresh, headerStatus, headerLabel } =
    useSystemStatus();
  const [sidebarHint, setSidebarHint] = React.useState<string | null>(null);

  const resetSidebarLayout = () => {
    try {
      window.localStorage.removeItem("revfolio-sidebar-collapsed");
      setSidebarHint(
        "Sidebar preference reset. Reload or expand using the sidebar toggle.",
      );
    } catch {
      setSidebarHint("Browser storage preference could not be modified.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
          Settings
        </h1>
        <p className="text-sm text-muted-foreground">
          Manage local interface preferences and inspect your active deployment
          boundaries.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Appearance</CardTitle>
          <CardDescription>
            Choose how {PRODUCT_IDENTITY.name} adapts to light and dark
            surfaces. Defaults to your operating system preference.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ThemeRadioCards />
        </CardContent>
      </Card>

      <GitHubConnectionsCard />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <SlidersHorizontal
                className="h-4 w-4 text-primary-text"
                aria-hidden="true"
              />
              <CardTitle>Workspace preferences</CardTitle>
            </div>
            <CardDescription>
              Local browser preferences stored only on this device.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  Diagnostics auto-refresh
                </p>
                <p className="text-[13px] text-muted-foreground">
                  Poll system readiness every 30 seconds while a tab is visible.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                role="switch"
                aria-checked={autoRefresh}
                onClick={() => setAutoRefresh(!autoRefresh)}
              >
                {autoRefresh ? "On" : "Off"}
              </Button>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-sm font-medium text-foreground">
                  Navigation sidebar preference
                </p>
                <p className="text-[13px] text-muted-foreground">
                  Clear the stored expanded or collapsed rail preference.
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={resetSidebarLayout}
              >
                Reset
              </Button>
            </div>
            {sidebarHint ? (
              <p className="pt-3 text-xs text-muted-foreground">
                {sidebarHint}
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck
                  className="h-4 w-4 text-primary-text"
                  aria-hidden="true"
                />
                <CardTitle>Local deployment boundary</CardTitle>
              </div>
              <Badge variant="secondary">Read-only</Badge>
            </div>
            <CardDescription>
              Runtime posture of this self-hosted local-first instance.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <dl className="divide-y divide-border text-[13px]">
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-muted-foreground">Instance mode</dt>
                <dd className="font-medium text-foreground">
                  {PRODUCT_IDENTITY.workspaceLabel}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-muted-foreground">Backend transport</dt>
                <dd className="font-medium text-foreground">
                  Same-origin server adapter
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-muted-foreground">Telemetry</dt>
                <dd className="font-medium text-foreground">Disabled</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-muted-foreground">
                  Readiness (last check)
                </dt>
                <dd>
                  <StatusIndicator
                    status={headerStatus}
                    label={headerLabel}
                    compact
                  />
                </dd>
              </div>
            </dl>

            <div className="pt-1">
              <Link
                href="/status"
                className="text-xs font-medium text-primary-text hover:underline"
              >
                Inspect full system diagnostics →
              </Link>
            </div>
          </CardContent>
        </Card>
      </div>

      <SessionCard />

      <Alert variant="neutral">
        <AlertTitle>Deferred configuration areas</AlertTitle>
        <AlertDescription>
          Multi-user accounts, workspace management and AI model selection
          controls are planned for upcoming releases and are intentionally
          omitted until those backend modules exist. Repository imports are
          managed on the Repositories page.
        </AlertDescription>
      </Alert>
    </div>
  );
}
