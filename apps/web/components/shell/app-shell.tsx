"use client";

import * as React from "react";
import { Header } from "@/components/shell/header";
import { SidebarContent } from "@/components/shell/sidebar";
import {
  StatusProvider,
  type StatusProviderProps,
} from "@/components/system/status-provider";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { PRODUCT_IDENTITY } from "@/lib/brand";
import { cn } from "@/lib/utils";

const SIDEBAR_STORAGE_KEY = "revfolio-sidebar-collapsed";

export interface AppShellProps {
  children: React.ReactNode;
  statusConfig?: Omit<StatusProviderProps, "children">;
}

export function AppShell({ children, statusConfig }: AppShellProps) {
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const mobileMenuTriggerRef = React.useRef<HTMLButtonElement | null>(null);

  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (saved === "true") {
        setCollapsed(true);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const desktopSidebarRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    const desktop = window.matchMedia("(min-width: 64rem)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const toggleCollapse = React.useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(
          SIDEBAR_STORAGE_KEY,
          next ? "true" : "false",
        );
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const handleCloseAutoFocus = React.useCallback((event: Event) => {
    if (mobileMenuTriggerRef.current) {
      event.preventDefault();
      if (window.matchMedia("(min-width: 64rem)").matches) {
        const sidebar = desktopSidebarRef.current;
        (
          sidebar?.querySelector<HTMLElement>('a[aria-current="page"]') ??
          sidebar?.querySelector<HTMLElement>("a[href]")
        )?.focus();
      } else mobileMenuTriggerRef.current.focus();
    }
  }, []);

  return (
    <StatusProvider {...statusConfig}>
      <div className="flex min-h-screen bg-background text-foreground">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-primary-foreground focus:shadow-md"
        >
          Skip to main content
        </a>

        <aside
          ref={desktopSidebarRef}
          aria-label="Workspace sidebar"
          className={cn(
            "hidden shrink-0 border-r border-sidebar-border bg-sidebar transition-[width] duration-150 lg:flex lg:flex-col",
            collapsed ? "w-14" : "w-60",
          )}
        >
          <div className="sticky top-0 h-screen">
            <SidebarContent
              collapsed={collapsed}
              onToggleCollapse={toggleCollapse}
              showCollapseToggle
              idPrefix="desktop"
            />
          </div>
        </aside>

        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent
            id="mobile-navigation-drawer"
            side="left"
            closeLabel="Close navigation menu"
            onCloseAutoFocus={handleCloseAutoFocus}
            className="p-0 lg:hidden"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>{PRODUCT_IDENTITY.name} navigation</SheetTitle>
              <SheetDescription>
                Primary workspace navigation and planned capabilities.
              </SheetDescription>
            </SheetHeader>
            <SidebarContent
              collapsed={false}
              onNavigate={() => setMobileOpen(false)}
              idPrefix="mobile"
            />
          </SheetContent>
        </Sheet>

        <div className="flex min-w-0 flex-1 flex-col">
          <Header
            mobileMenuTriggerRef={mobileMenuTriggerRef}
            onOpenMobileMenu={() => setMobileOpen(true)}
            mobileMenuOpen={mobileOpen}
          />

          <main id="main-content" tabIndex={-1} className="flex-1 outline-none">
            <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6 lg:px-8">
              {children}
            </div>
          </main>
        </div>
      </div>
    </StatusProvider>
  );
}
