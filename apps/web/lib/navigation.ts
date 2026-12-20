export interface PrimaryNavItem {
  href: "/" | "/repositories" | "/status" | "/settings";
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
    href: "/repositories",
    label: "Repositories",
    description: "Import public and private GitHub repositories into projects",
  },
  {
    href: "/status",
    label: "System status",
    description: "Local infrastructure and optional AI readiness",
  },
  {
    href: "/settings",
    label: "Settings",
    description: "Appearance, GitHub connections and session",
  },
] as const;

export const PLANNED_CAPABILITIES: readonly PlannedCapabilityItem[] = [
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

/** True when `pathname` is the item's page or one of its nested pages. */
export function isNavItemActive(
  href: PrimaryNavItem["href"],
  pathname: string,
) {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function getPageTitle(pathname: string): string {
  const matched = PRIMARY_NAV_ITEMS.find((item) =>
    isNavItemActive(item.href, pathname),
  );
  if (matched) return matched.label;
  if (pathname === "/unlock") return "Unlock";
  return "Page not found";
}
