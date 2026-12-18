"use client";

import * as React from "react";
import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const THEME_OPTIONS = [
  {
    value: "light",
    label: "Light",
    description: "Clean high-contrast slate workspace for bright environments.",
    Icon: Sun,
  },
  {
    value: "dark",
    label: "Dark",
    description: "Low-glare technical slate surfaces for focused sessions.",
    Icon: Moon,
  },
  {
    value: "system",
    label: "System",
    description: "Follows your operating system appearance automatically.",
    Icon: Monitor,
  },
] as const;

export function ThemeMenuButton() {
  const { theme = "system", resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const TriggerIcon = !mounted
    ? Monitor
    : theme === "system"
      ? Monitor
      : resolvedTheme === "dark"
        ? Moon
        : Sun;

  const activeLabel = mounted
    ? (THEME_OPTIONS.find((opt) => opt.value === theme)?.label ?? "System")
    : "System";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Appearance theme: ${activeLabel}`}
          className="h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <TriggerIcon className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{activeLabel}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Appearance</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={mounted ? theme : "system"}
          onValueChange={setTheme}
        >
          {THEME_OPTIONS.map(({ value, label, Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon
                className="h-3.5 w-3.5 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{label}</span>
              {value === "system" ? (
                <span className="ml-auto pl-3 text-[11px] text-muted-foreground">
                  Default
                </span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThemeRadioCards() {
  const { theme = "system", resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  const currentTheme = mounted ? theme : "system";
  const groupRef = React.useRef<HTMLDivElement>(null);

  // Radio-group keyboard pattern: one Tab stop; arrow keys move and select.
  const onKeyDown = (event: React.KeyboardEvent, index: number) => {
    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    setTheme(THEME_OPTIONS[next].value);
    groupRef.current
      ?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
      [next]?.focus();
  };

  return (
    <div
      ref={groupRef}
      role="radiogroup"
      aria-label="Theme preference"
      className="grid grid-cols-1 gap-3 sm:grid-cols-3"
    >
      {THEME_OPTIONS.map(({ value, label, description, Icon }, index) => {
        const hasSelection = THEME_OPTIONS.some(
          (option) => option.value === currentTheme,
        );
        const selected = currentTheme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected || (!hasSelection && index === 0) ? 0 : -1}
            onKeyDown={(event) => onKeyDown(event, index)}
            onClick={() => setTheme(value)}
            className={cn(
              "flex flex-col items-start gap-2 rounded-lg border p-4 text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected
                ? "border-primary bg-accent/55 text-foreground"
                : "border-input bg-card text-foreground hover:bg-muted/60",
            )}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Icon
                  className={cn(
                    "h-4 w-4",
                    selected ? "text-primary-text" : "text-muted-foreground",
                  )}
                  aria-hidden="true"
                />
                <span className="text-sm font-medium">{label}</span>
              </div>
              {selected ? (
                <Check
                  className="h-4 w-4 text-primary-text"
                  aria-hidden="true"
                />
              ) : null}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {description}
            </p>
            {value === "system" && mounted ? (
              <span className="font-mono text-[11px] text-muted-foreground">
                Active system mode:{" "}
                {resolvedTheme === "dark" ? "Dark" : "Light"}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
