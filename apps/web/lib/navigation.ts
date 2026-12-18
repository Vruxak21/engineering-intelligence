export interface PrimaryNavItem {
  href: "/" | "/status" | "/settings";
  label: string;
  description: string;
}

export interface PlannedCapabilityItem {
  label: string;
  detail: string;
}

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavItem[] = [
  {
    href: "/",
    label: "Overview",
    description: "Workspace orientation and connected scope",
  },
  {
    href: "/status",
    label: "System status",
    description: "Local infrastructure and optional AI readiness",
  },
  {
    href: "/settings",
    label: "Settings",
    description: "Appearance and local instance preferences",
  },
] as const;

export const PLANNED_CAPABILITIES: readonly PlannedCapabilityItem[] = [
  {
    label: "Repositories",
    detail: "Connect and index local workspaces",
  },
  {
    label: "Ask AI",
    detail: "Evidence-backed engineering answers",
  },
  {
    label: "Code intelligence",
    detail: "Symbols, definitions and references",
  },
  {
    label: "Documentation",
    detail: "Living architecture and module docs",
  },
  {
    label: "Git history",
    detail: "Revision context and change provenance",
  },
  {
    label: "Knowledge graph",
    detail: "Relationships across code and specs",
  },
  {
    label: "Engineering decisions",
    detail: "Architectural records and rationale",
  },
  {
    label: "Reports",
    detail: "Verification and engineering summaries",
  },
] as const;

export function getPageTitle(pathname: string): string {
  const matched = PRIMARY_NAV_ITEMS.find((item) => item.href === pathname);
  if (matched) return matched.label;
  return "Page not found";
}
