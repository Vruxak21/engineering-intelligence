"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
} from "lucide-react";
import { RevfolioMark } from "@/components/brand/revfolio-mark";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PRODUCT_IDENTITY } from "@/lib/brand";
import {
  isNavItemActive,
  PLANNED_CAPABILITIES,
  PRIMARY_NAV_ITEMS,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";

const NAV_ICONS = {
  "/": LayoutGrid,
  "/repositories": FolderGit2,
  "/status": Activity,
  "/settings": Settings,
} as const;

export interface SidebarContentProps {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
  showCollapseToggle?: boolean;
  idPrefix?: string;
}

export function SidebarContent({
  collapsed = false,
  onToggleCollapse,
  onNavigate,
  showCollapseToggle = false,
  idPrefix = "desktop",
}: SidebarContentProps) {
  const pathname = usePathname();
  const [plannedOpen, setPlannedOpen] = React.useState(false);
  const disclosureId = `${idPrefix}-planned-capabilities`;

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div
        className={cn(
          "flex h-12 shrink-0 items-center border-b border-sidebar-border px-3",
          collapsed ? "justify-center" : "justify-between gap-2",
          !showCollapseToggle && !collapsed && "pr-12",
        )}
      >
        <Link
          href="/"
          onClick={onNavigate}
          aria-label={
            collapsed
              ? `${PRODUCT_IDENTITY.name} — ${PRODUCT_IDENTITY.category}`
              : undefined
          }
          className={cn(
            "flex items-center gap-2.5 rounded-md px-1 py-1 text-foreground transition-colors hover:bg-sidebar-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            collapsed && "justify-center px-1.5",
          )}
        >
          <RevfolioMark className="h-6 w-6 text-foreground" />
          {!collapsed ? (
            <div className="flex flex-col leading-none">
              <span className="text-sm font-semibold tracking-tight">
                {PRODUCT_IDENTITY.name}
              </span>
              <span className="mt-0.5 text-[11px] font-medium text-muted-foreground">
                {PRODUCT_IDENTITY.category}
              </span>
            </div>
          ) : null}
        </Link>

        {showCollapseToggle && !collapsed && onToggleCollapse ? (
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggleCollapse}
            aria-label="Collapse sidebar"
            aria-expanded={!collapsed}
            className="text-muted-foreground hover:text-foreground"
          >
            <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {!collapsed ? (
        <div className="border-b border-sidebar-border px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
              Workspace
            </span>
            <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] font-medium text-secondary-foreground">
              Local
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs font-medium text-foreground">
            {PRODUCT_IDENTITY.workspaceLabel}
          </p>
        </div>
      ) : null}

      <div className="flex flex-1 flex-col overflow-y-auto px-2 py-3">
        <TooltipProvider delayDuration={200}>
          <nav aria-label="Primary navigation" className="space-y-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const Icon = NAV_ICONS[item.href];
              const isActive = isNavItemActive(item.href, pathname);

              const linkEl = (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={isActive ? "page" : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    collapsed && "justify-center px-0",
                    isActive
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-4 w-4 shrink-0",
                      isActive ? "text-primary-text" : "text-muted-foreground",
                    )}
                    aria-hidden="true"
                  />
                  {!collapsed ? <span>{item.label}</span> : null}
                </Link>
              );

              if (collapsed) {
                return (
                  <Tooltip key={item.href}>
                    <TooltipTrigger asChild>{linkEl}</TooltipTrigger>
                    <TooltipContent side="right">{item.label}</TooltipContent>
                  </Tooltip>
                );
              }

              return linkEl;
            })}
          </nav>
        </TooltipProvider>

        {!collapsed ? (
          <>
            <Separator className="my-4 bg-sidebar-border" />
            <div className="px-1">
              <button
                type="button"
                aria-expanded={plannedOpen}
                aria-controls={disclosureId}
                onClick={() => setPlannedOpen((prev) => !prev)}
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>Coming next</span>
                {plannedOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>

              {plannedOpen ? (
                <div id={disclosureId} className="mt-1.5 space-y-1 pl-2">
                  <p className="px-1.5 pb-1 text-[11px] leading-snug text-muted-foreground">
                    Planned capabilities are not interactive yet.
                  </p>
                  <ul className="space-y-1">
                    {PLANNED_CAPABILITIES.map((cap) => (
                      <li
                        key={cap.label}
                        className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-xs text-muted-foreground"
                      >
                        <span className="truncate">{cap.label}</span>
                        <span className="shrink-0 text-[10px] uppercase tracking-wide">
                          Planned
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {showCollapseToggle && collapsed && onToggleCollapse ? (
        <div className="border-t border-sidebar-border p-2">
          <TooltipProvider delayDuration={200}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={onToggleCollapse}
                  aria-label="Expand sidebar"
                  aria-expanded={!collapsed}
                  className="w-full text-muted-foreground hover:text-foreground"
                >
                  <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="right">Expand sidebar</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        </div>
      ) : null}
    </div>
  );
}
