import * as React from "react";
import { Button } from "@/components/ui/button";

/**
 * A button that loads more of a list. While loading it is marked as disabled but stays
 * focusable: a truly disabled button loses the keyboard focus to the page.
 */
export function LoadButton({
  loading,
  onLoad,
  children,
}: {
  loading: boolean;
  onLoad: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      aria-disabled={loading || undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      onClick={() => {
        if (!loading) onLoad();
      }}
    >
      {children}
    </Button>
  );
}

/**
 * Moves the focus to the first new item when the button that loaded it is gone, because
 * there is no more to load. Call `expect` when the button is used, and `settle` in a layout
 * effect of the new items: a later effect could belong to the items before them.
 */
export function useFocusAfterLoad() {
  const wanted = React.useRef<(() => HTMLElement | null) | null>(null);
  return React.useMemo(
    () => ({
      expect: (find: () => HTMLElement | null) => {
        wanted.current = find;
      },
      settle: () => {
        const find = wanted.current;
        wanted.current = null;
        // Only when the focus was lost, never away from where the reader went meanwhile.
        if (find && document.activeElement === document.body) find()?.focus();
      },
    }),
    [],
  );
}
