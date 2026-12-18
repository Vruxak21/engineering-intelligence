/**
 * Computed-color contrast measurement for Playwright (UI-001-F-005).
 *
 * `measureContrast` runs inside the page. Colors are converted with the browser's own
 * CSS engine (`color-mix(in srgb, <computed> 100%, transparent 0%)`), which accepts every
 * computed serialization Chromium emits (rgb, lab, oklch, color()) and returns floating
 * point sRGB with alpha. Backgrounds are composited from the nearest opaque ancestor down
 * to the element, applying element and ancestor opacity as group opacity. Paint that cannot
 * be modelled (background images, filters, blend modes) is reported as `indeterminate`;
 * unparseable colors are `unsupported`; missing selectors are `missing`. None of these pass.
 */

export type ContrastKind = "text" | "non-text" | "focus-ring";

export interface ContrastSpec {
  name: string;
  selector: string;
  kind?: ContrastKind;
  /** Measure every match instead of the first. */
  all?: boolean;
  /** Justification for an element that legitimately does not exist in this state. */
  inapplicableIfMissing?: string;
  /** For non-text: CSS property holding the indicator color. */
  property?: "borderTopColor" | "outlineColor" | "color";
}

export type ContrastStatus =
  "measured" | "missing" | "inapplicable" | "unsupported" | "indeterminate";

export interface ContrastResult {
  name: string;
  index: number;
  status: ContrastStatus;
  kind: ContrastKind;
  ratio: number | null;
  exactRatio?: number;
  threshold: number;
  pass: boolean;
  foreground: string | null;
  background: string | null;
  detail: string;
}

export function measureContrast(specs: ContrastSpec[]): ContrastResult[] {
  type Rgba = [number, number, number, number];
  type Rgb = [number, number, number];

  const probe = document.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.append(probe);

  function toSrgb(css: string): Rgba | null {
    if (!css || !CSS.supports("color", css)) return null;
    probe.style.color = "";
    probe.style.color = `color-mix(in srgb, ${css} 100%, transparent 0%)`;
    const value = getComputedStyle(probe).color;
    const match =
      /^color\(srgb (-?[\d.e+-]+) (-?[\d.e+-]+) (-?[\d.e+-]+)(?: \/ ([\d.e+-]+))?\)$/.exec(
        value,
      );
    if (!match) return null;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [
      clamp(Number(match[1])),
      clamp(Number(match[2])),
      clamp(Number(match[3])),
      match[4] === undefined ? 1 : clamp(Number(match[4])),
    ];
  }

  const over = (top: Rgba, under: Rgb): Rgb => [
    top[0] * top[3] + under[0] * (1 - top[3]),
    top[1] * top[3] + under[1] * (1 - top[3]),
    top[2] * top[3] + under[2] * (1 - top[3]),
  ];
  const lerp = (a: Rgb, b: Rgb, t: number): Rgb => [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
  const luminance = ([r, g, b]: Rgb) => {
    const lin = (v: number) =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  };
  const ratioOf = (a: Rgb, b: Rgb) => {
    const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const hex = (c: Rgb) =>
    "#" +
    c
      .map((v) =>
        Math.round(v * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");

  /** Renders the layer stack from the nearest opaque ancestor down to `chain`'s end. */
  function paint(
    chain: Element[],
    topLayer: Rgba | null,
  ): { color: Rgb } | { error: string; unsupported?: boolean } {
    let start = -1;
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const style = getComputedStyle(chain[i]);
      const bg = toSrgb(style.backgroundColor);
      if (!bg)
        return {
          error: `unsupported background ${style.backgroundColor}`,
          unsupported: true,
        };
      if (
        bg[3] >= 0.999 &&
        Number(style.opacity) === 1 &&
        style.backgroundImage === "none"
      ) {
        start = i;
        break;
      }
    }
    if (start < 0) return { error: "no opaque backdrop in ancestor chain" };
    for (let i = 0; i <= start; i += 1) {
      const style = getComputedStyle(chain[i]);
      if (
        Number(style.opacity) < 1 ||
        style.filter !== "none" ||
        style.mixBlendMode !== "normal"
      )
        return {
          error: `group effect above backdrop on <${chain[i].tagName.toLowerCase()}>`,
        };
    }
    const base = toSrgb(getComputedStyle(chain[start]).backgroundColor)!;
    const backdrop: Rgb = [base[0], base[1], base[2]];

    const render = (i: number, under: Rgb): Rgb | string => {
      if (i >= chain.length) return topLayer ? over(topLayer, under) : under;
      const style = getComputedStyle(chain[i]);
      if (style.backgroundImage !== "none")
        return `background-image on <${chain[i].tagName.toLowerCase()}>`;
      if (style.filter !== "none" || style.mixBlendMode !== "normal")
        return `filter or blend mode on <${chain[i].tagName.toLowerCase()}>`;
      const bg = toSrgb(style.backgroundColor);
      if (!bg) return `unsupported background ${style.backgroundColor}`;
      const inner = render(i + 1, over(bg, under));
      if (typeof inner === "string") return inner;
      return lerp(under, inner, Number(style.opacity));
    };
    const result = render(start + 1, backdrop);
    return typeof result === "string" ? { error: result } : { color: result };
  }

  function ancestry(element: Element): Element[] {
    const chain: Element[] = [];
    for (let el: Element | null = element; el; el = el.parentElement)
      chain.unshift(el);
    return chain;
  }

  /**
   * Colour of the outermost solid, unblurred box-shadow ring. Tailwind composes offset,
   * ring and drop-shadow layers; transparent placeholders and blurred drop shadows are
   * not focus indicators.
   */
  function ringColor(value: string): string | null {
    if (value === "none") return null;
    const layers: string[] = [];
    let depth = 0;
    let current = "";
    for (const ch of value) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === "," && depth === 0) {
        layers.push(current.trim());
        current = "";
      } else current += ch;
    }
    layers.push(current.trim());
    let best: { color: string; spread: number } | null = null;
    for (const layer of layers) {
      if (layer.includes("inset")) continue;
      const color =
        /(?:rgba?|lab|lch|oklab|oklch|color|hsla?|hwb)\([^)]*\)/.exec(
          layer,
        )?.[0];
      if (!color) continue;
      const [, , blur = 0, spread = 0] = layer
        .replace(color, "")
        .trim()
        .split(/\s+/)
        .map((v) => Number.parseFloat(v));
      const rgba = toSrgb(color);
      if (!rgba || rgba[3] === 0 || blur > 0 || spread <= 0) continue;
      if (!best || spread > best.spread) best = { color, spread };
    }
    return best?.color ?? null;
  }

  const results: ContrastResult[] = [];
  for (const spec of specs) {
    const kind = spec.kind ?? "text";
    const nodes = Array.from(document.querySelectorAll(spec.selector)).filter(
      (el) => (el as HTMLElement).getClientRects().length > 0,
    );
    const base = {
      name: spec.name,
      kind,
      ratio: null,
      foreground: null,
      background: null,
    };
    if (nodes.length === 0) {
      const applicable = spec.inapplicableIfMissing === undefined;
      results.push({
        ...base,
        index: 0,
        status: applicable ? "missing" : "inapplicable",
        threshold: 0,
        pass: !applicable,
        detail: applicable
          ? `no visible element for ${spec.selector}`
          : spec.inapplicableIfMissing!,
      });
      continue;
    }
    (spec.all ? nodes : nodes.slice(0, 1)).forEach((node, index) => {
      const style = getComputedStyle(node);
      const size = Number.parseFloat(style.fontSize);
      const weight = Number(style.fontWeight);
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      const threshold = kind === "text" ? (large ? 3 : 4.5) : 3;

      let fgCss: string;
      let chain: Element[];
      if (kind === "text") {
        fgCss = style.color;
        chain = ancestry(node);
      } else if (kind === "focus-ring") {
        const ring = ringColor(style.boxShadow);
        if (
          style.outlineStyle !== "none" &&
          Number.parseFloat(style.outlineWidth) > 0
        ) {
          fgCss = style.outlineColor;
        } else if (ring) {
          fgCss = ring;
        } else {
          results.push({
            ...base,
            index,
            status: "missing",
            threshold,
            pass: false,
            detail: "no visible focus indicator",
          });
          return;
        }
        chain = ancestry(node.parentElement ?? node);
      } else {
        fgCss = style[spec.property ?? "borderTopColor"];
        chain = ancestry(node.parentElement ?? node);
      }

      const fg = toSrgb(fgCss);
      if (!fg) {
        results.push({
          ...base,
          index,
          status: "unsupported",
          threshold,
          pass: false,
          detail: `unsupported color ${fgCss}`,
        });
        return;
      }
      const background = paint(chain, null);
      if ("error" in background) {
        results.push({
          ...base,
          index,
          status: background.unsupported ? "unsupported" : "indeterminate",
          threshold,
          pass: false,
          detail: background.error,
        });
        return;
      }
      let foreground: Rgb;
      if (kind === "text") {
        const painted = paint(chain, fg);
        if ("error" in painted) {
          results.push({
            ...base,
            index,
            status: "indeterminate",
            threshold,
            pass: false,
            detail: painted.error,
          });
          return;
        }
        foreground = painted.color;
      } else {
        foreground = over(fg, background.color);
      }
      const exact = ratioOf(foreground, background.color);
      results.push({
        ...base,
        index,
        status: "measured",
        // Rounded for reporting only; the threshold is applied to the exact ratio.
        ratio: Math.round(exact * 100) / 100,
        exactRatio: exact,
        threshold,
        pass: exact >= threshold,
        foreground: hex(foreground),
        background: hex(background.color),
        detail: `${kind}${large && kind === "text" ? " (large)" : ""} · ${size}px/${weight}`,
      });
    });
  }
  probe.remove();
  return results;
}

/** Converts one CSS color string; exposed for reference tests of unsupported input. */
export function convertColor(css: string): number[] | null {
  if (!css || !CSS.supports("color", css)) return null;
  const el = document.createElement("span");
  document.body.append(el);
  el.style.color = `color-mix(in srgb, ${css} 100%, transparent 0%)`;
  const value = getComputedStyle(el).color;
  el.remove();
  const match = /^color\(srgb ([^ ]+) ([^ ]+) ([^ )]+)(?: \/ ([^)]+))?\)$/.exec(
    value,
  );
  return match
    ? [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4] ?? 1),
      ]
    : null;
}
