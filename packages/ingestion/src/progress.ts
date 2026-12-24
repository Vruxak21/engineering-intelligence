/**
 * Parses `git clone --progress` stderr into a monotonic percentage. Raw Git output is
 * never stored or returned; only the derived numbers leave this module.
 */

export type CloneProgress = {
  percent: number;
  receivedBytes: number;
};

const UNIT_BYTES: Record<string, number> = {
  bytes: 1,
  byte: 1,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
};

/** Maps clone stages onto 0–100: receiving objects 0–85, resolving deltas 85–100. */
export function createCloneProgressParser() {
  let buffer = "";
  let percent = 0;
  let receivedBytes = 0;

  function consumeLine(line: string) {
    const receiving = /Receiving objects:\s+(\d{1,3})%/i.exec(line);
    if (receiving) {
      const value = Math.min(100, Number(receiving[1]));
      percent = Math.max(percent, Math.round(value * 0.85));
      // e.g. "Receiving objects:  50% (5/10), 1.50 MiB | 1.00 MiB/s"
      const transferred = /,\s+(\d+(?:\.\d+)?)\s+(bytes?|KiB|MiB|GiB)\b/i.exec(
        line,
      );
      if (transferred) {
        const bytes = Math.round(
          Number(transferred[1]) *
            (UNIT_BYTES[transferred[2]!.toLowerCase()] ?? 1),
        );
        if (Number.isFinite(bytes))
          receivedBytes = Math.max(receivedBytes, bytes);
      }
      return;
    }
    const resolving = /Resolving deltas:\s+(\d{1,3})%/i.exec(line);
    if (resolving) {
      const value = Math.min(100, Number(resolving[1]));
      percent = Math.max(percent, 85 + Math.round(value * 0.15));
    }
  }

  return {
    push(chunk: string): CloneProgress {
      buffer += chunk;
      // Git rewrites progress lines with carriage returns.
      const parts = buffer.split(/[\r\n]/);
      buffer = parts.pop() ?? "";
      if (buffer.length > 4096) buffer = buffer.slice(-4096);
      for (const part of parts) consumeLine(part);
      return { percent, receivedBytes };
    },
    current(): CloneProgress {
      return { percent, receivedBytes };
    },
  };
}

/** Overall import percentage from a phase and the phase's own 0–100 progress. */
export function overallPercent(
  phase:
    "resolving" | "cloning" | "reading" | "discovering" | "publishing" | "done",
  phasePercent = 0,
) {
  const clamp = Math.max(0, Math.min(100, phasePercent));
  switch (phase) {
    case "resolving":
      return Math.round(clamp * 0.05);
    case "cloning":
    // ING-003: reading an archive or folder takes the place of cloning.
    case "reading":
      return 5 + Math.round(clamp * 0.65);
    case "discovering":
      return 70 + Math.round(clamp * 0.25);
    case "publishing":
      return 95 + Math.round(clamp * 0.04);
    case "done":
      return 100;
  }
}
